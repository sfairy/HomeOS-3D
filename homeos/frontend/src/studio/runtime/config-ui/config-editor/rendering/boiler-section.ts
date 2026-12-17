/**
 * 「采暖」配置段（取暖壁挂炉）。
 *
 * 取暖壁挂炉在 3D 场景里是挂在 `heating-boiler` 模型上的标准控件，后端按
 * `APPLIANCE_RULES['heatingBoilers']` 校验完整字段；早期版本只保存了「主实体 +
 * 两个开关」，缺 `id` / `floorId` / `modelId` / `label` 等身份字段，保存会直接 422。
 * 这里统一补齐标准条目形状，并接入模型选择、主实体选择与附加功能分区。
 */
import { BOILER_COPY, extraTypes, floorHeatingSourceAllowed } from '../../../climate/climate'
import { catalogEntityLabel } from './catalog-entity-label'
import { appendFloorHeatingSection, pruneFloorHeating } from './floor-heating-section'
import { bindPickerRow } from './picker-row'
import { openConfigurationPicker } from '../../configuration-picker'

/** 一条壁挂炉绑定记录（与后端 `heatingBoilers[]` 的完整字段一一对应）。 */
export type BoilerBinding = {
  id: string
  floorId: string
  modelId: string
  label: string
  entityId: string
  deviceId: string
  deviceName: string
  icon: string
  size: number
  iconSize: number
  hitSize: number
  visible: boolean
  clickAction: string
  /** `thermostat` | `climate`（后端同枚举）。 */
  heatingPanelStyle: string
  /** 制热时显示本层地暖盘管（布尔，`=== true` 判定）。 */
  underfloorHeating: boolean
  /** 地暖动画跟随：`false` 关闭，或从附加功能中选择来源实体。 */
  floorHeating?: false | { entityId: string; active?: string }
  extraControls: any[]
  extraDevices: any[]
  [key: string]: any
}

type CatalogEntity = {
  entityId?: string
  entity_id?: string
  name?: string
  original_name?: string
  attributes?: { friendly_name?: string }
  deviceId?: string
  device_id?: string
}

type BoilerModel = {
  id?: string
  name?: string
  remark?: string
  type?: string
  x?: number
  y?: number
}

type BoilerEditorHost = {
  deviceKind?: string
  floorSelection?: string
  sceneMetadata?: {
    floors?: ReadonlyArray<{
      id?: string
      name?: string
      heatingBoilers?: ReadonlyArray<BoilerModel>
    }>
  } | null
  draftProperties: { environment?: { heatingBoilers?: BoilerBinding[] } & Record<string, unknown> }
  entities: ReadonlyArray<CatalogEntity>
  errorMessageElement: { textContent: string }
  pickerGeneration: number
  pickerHandle: { close?: () => void } | null
  editorDialogElement?: { ownerDocument: Document }
  isDisposed: boolean
  isAccessAllowed: boolean
  pickers?: {
    entity?: (options: {
      trigger: unknown
      current: string
      deviceKind: string
      domain?: string
      title: string
      onSelect: (entityId: string) => void
    }) => Promise<{ close?: () => void } | null | undefined>
    device?: (options: {
      trigger: unknown
      current: string
      deviceKind: string
      deviceIcon?: string
      title: string
      onSelect: (deviceProfile: { deviceId?: string; name?: string } | null) => void
    }) => Promise<{ close?: () => void } | null | undefined>
  }
  createElement: <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ) => HTMLElementTagNameMap[K]
  createButton: (label: string, onClick: () => unknown) => HTMLButtonElement & { className?: string }
}

type BoilerSectionDeps = {
  editorHost: BoilerEditorHost
  createConfigSection: (sectionTitle: string) => HTMLElement
  createConfigRow: (parentSectionElement: HTMLElement) => HTMLElement
  createSettingRow: (rowContainer: HTMLElement, rowLabel: string, rowControl: HTMLElement) => HTMLElement
  /** 下拉行（参数较多，按不透明回调保留）。 */
  createSelectRow: (...args: unknown[]) => unknown
  refreshEditorPreview: (markChanged?: boolean) => unknown
  /** 整面板重绘（选择实体后要刷新分段标题）。 */
  renderPanel: () => unknown
}

type BoilerEnvironment = { heatingBoilers?: BoilerBinding[] } & Record<string, unknown>

/** 可选的面板形态（与后端 `{thermostat, climate}` 同枚举）。 */
const PANEL_STYLES: ReadonlyArray<[string, string]> = [
  ['thermostat', BOILER_COPY.heatingPanelStyleThermostat],
  ['climate', BOILER_COPY.heatingPanelStyleClimate],
]
const BOILER_ICON_PATTERN = /^mdi:[a-z0-9][a-z0-9-]{0,119}$/
const ENTITY_ID_PATTERN = /^[a-z_]+\.[a-z0-9_]+$/
const BOILER_CLICK_ACTIONS = ['focus', 'turn-on-focus', 'turn-on', 'turn-on-panel']

function currentFloorId(editorHost: BoilerEditorHost): string {
  return String(editorHost.floorSelection || editorHost.sceneMetadata?.floors?.[0]?.id || '')
}

function floorBoilerModels(editorHost: BoilerEditorHost, floorId: string): BoilerModel[] {
  const floors = editorHost.sceneMetadata?.floors || []
  const floor =
    floors.find((floorProbe) => String(floorProbe.id || '') === floorId) || (floorId ? undefined : floors[0])
  const models = floor?.heatingBoilers
  return Array.isArray(models)
    ? models.filter((model): model is BoilerModel => Boolean(model) && typeof model === 'object' && !!model.id)
    : []
}

function modelLabel(model: BoilerModel | undefined): string {
  if (!model) return ''
  const remark = String(model.remark || '').trim()
  const name = String(model.name || '').trim()
  return remark && name ? remark + ' · ' + name : remark || name || String(model.id || '')
}

function catalogEntityFor(editorHost: BoilerEditorHost, entityId: string): CatalogEntity | undefined {
  if (!entityId) return undefined
  return (editorHost.entities || []).find((entry) => String(entry.entityId || entry.entity_id || '') === entityId)
}

function catalogDeviceIdOf(entry: CatalogEntity | undefined): string {
  return String(entry?.deviceId || entry?.device_id || '')
}

function catalogEntityName(editorHost: BoilerEditorHost, entry: CatalogEntity | undefined): string {
  if (!entry) return ''
  const entityId = String(entry.entityId || entry.entity_id || '')
  return (
    catalogEntityLabel(editorHost, entityId) ||
    String(entry.attributes?.friendly_name || entry.name || entry.original_name || '').trim()
  )
}

function legacyClimateEntityId(boiler: Pick<BoilerBinding, 'entityId' | 'deviceId'>): string {
  if (typeof boiler.entityId === 'string' && boiler.entityId) return boiler.entityId
  const deviceId = String(boiler.deviceId || '')
  return deviceId.startsWith('climate.') ? deviceId : ''
}

function ensureUniqueBoilerId(environment: BoilerEnvironment, floorId: string, own?: BoilerBinding): string {
  const taken = new Set(
    (Array.isArray(environment.heatingBoilers) ? environment.heatingBoilers : [])
      .filter((candidate) => candidate && candidate !== own)
      .map((candidate) => String(candidate.id || '')),
  )
  const baseId = 'heating-boiler-' + (floorId || 'default')
  let nextId = baseId
  let suffix = 2
  while (taken.has(nextId)) nextId = baseId + '-' + suffix++
  return nextId
}

/**
 * 把一条存量壁挂炉记录规整成完整条目（原地修改）。
 *
 * 兼容早期只存 `deviceId = 'climate.xxx'` 的文档：把该值迁到 `entityId`，再从实体目录
 * 反查 HA 设备 ID / 名称；缺省字段全部补成后端可接受的值。
 */
function normalizeBoilerBinding(
  editorHost: BoilerEditorHost,
  boiler: BoilerBinding,
  fallbackFloorId: string,
  environment?: BoilerEnvironment,
): BoilerBinding {
  const floorId = String(boiler.floorId || fallbackFloorId || '')
  boiler.floorId = floorId
  if (!boiler.id)
    boiler.id = environment
      ? ensureUniqueBoilerId(environment, floorId, boiler)
      : 'heating-boiler-' + (floorId || 'default')

  const models = floorBoilerModels(editorHost, floorId)
  if (!boiler.modelId) boiler.modelId = models[0]?.id ? String(models[0].id) : ''

  const wasLegacyClimateDeviceId = !boiler.entityId && String(boiler.deviceId || '').startsWith('climate.')
  const entityId = legacyClimateEntityId(boiler)
  boiler.entityId = entityId
  const catalogEntry = catalogEntityFor(editorHost, entityId)
  if (entityId) {
    const catalogDeviceId = catalogDeviceIdOf(catalogEntry)
    boiler.deviceId = catalogDeviceId || (wasLegacyClimateDeviceId ? '' : String(boiler.deviceId || ''))
    const resolvedName = catalogEntityName(editorHost, catalogEntry)
    if (resolvedName) boiler.deviceName = resolvedName
    else if (typeof boiler.deviceName !== 'string') boiler.deviceName = ''
  } else if (typeof boiler.deviceName !== 'string') boiler.deviceName = ''
  if (typeof boiler.deviceId !== 'string') boiler.deviceId = ''

  const selectedModel = models.find((model) => String(model.id || '') === String(boiler.modelId || ''))
  if (typeof boiler.label !== 'string' || !boiler.label.trim())
    boiler.label = String(selectedModel?.name || catalogEntityName(editorHost, catalogEntry) || BOILER_COPY.label)

  if (typeof boiler.icon !== 'string' || !BOILER_ICON_PATTERN.test(boiler.icon)) boiler.icon = 'mdi:water-boiler'
  if (!Number.isFinite(boiler.size) || boiler.size <= 0) boiler.size = 56
  if (!Number.isFinite(boiler.iconSize) || boiler.iconSize <= 0) boiler.iconSize = 24
  if (!Number.isFinite(boiler.hitSize) || boiler.hitSize <= 0) boiler.hitSize = 64
  if (typeof boiler.visible !== 'boolean') boiler.visible = true
  if (!BOILER_CLICK_ACTIONS.includes(boiler.clickAction)) boiler.clickAction = 'focus'

  const legacyPanelStyle = boiler.panelStyle
  if (boiler.heatingPanelStyle !== 'thermostat' && boiler.heatingPanelStyle !== 'climate')
    boiler.heatingPanelStyle = legacyPanelStyle === 'air-conditioner' ? 'climate' : 'thermostat'
  delete boiler.panelStyle
  if (typeof boiler.underfloorHeating !== 'boolean') boiler.underfloorHeating = true

  const primaryDeviceId = typeof boiler.deviceId === 'string' ? boiler.deviceId : ''
  const seenDevices = new Set<string>()
  const normalizedDevices: any[] = []
  for (const rawDevice of Array.isArray(boiler.extraDevices) ? boiler.extraDevices : []) {
    if (!rawDevice || typeof rawDevice !== 'object') continue
    const deviceId = String(rawDevice.deviceId || '').trim()
    if (!deviceId || deviceId === primaryDeviceId || seenDevices.has(deviceId)) continue
    seenDevices.add(deviceId)
    normalizedDevices.push({
      deviceId,
      deviceName: typeof rawDevice.deviceName === 'string' ? rawDevice.deviceName : deviceId,
    })
  }
  boiler.extraDevices = normalizedDevices

  const seenControls = new Set<string>()
  const normalizedControls: any[] = []
  for (const rawControl of Array.isArray(boiler.extraControls) ? boiler.extraControls : []) {
    if (!rawControl || typeof rawControl !== 'object') continue
    const controlEntityId = String(rawControl.entityId || '')
    if (
      !controlEntityId ||
      controlEntityId === boiler.entityId ||
      seenControls.has(controlEntityId) ||
      !ENTITY_ID_PATTERN.test(controlEntityId)
    )
      continue
    seenControls.add(controlEntityId)
    const control: Record<string, unknown> = {
      entityId: controlEntityId,
      type: extraTypes(controlEntityId)[0],
    }
    if (rawControl.independent === true) control.independent = true
    else if (typeof rawControl.sourceDeviceId === 'string' && seenDevices.has(rawControl.sourceDeviceId))
      control.sourceDeviceId = rawControl.sourceDeviceId
    if (Number.isInteger(rawControl.columns) && rawControl.columns >= 1 && rawControl.columns <= 4)
      control.columns = rawControl.columns
    if (Number.isInteger(rawControl.rows) && rawControl.rows >= 1 && rawControl.rows <= 2)
      control.rows = rawControl.rows
    normalizedControls.push(control)
  }
  boiler.extraControls = normalizedControls
  normalizeBoilerFloorHeating(boiler)
  return boiler
}

/** 规整 `floorHeating`：非法来源/已从附加功能移除的来源自动降级为 `false`。 */
function normalizeBoilerFloorHeating(boiler: BoilerBinding): void {
  const rule = boiler.floorHeating
  if (rule === undefined || rule === false) return
  const source = rule && typeof rule === 'object' ? rule.entityId : ''
  if (
    typeof source !== 'string' ||
    !floorHeatingSourceAllowed(source) ||
    !(boiler.extraControls || []).some((control: any) => control?.entityId === source)
  ) {
    boiler.floorHeating = false
    return
  }
  if (source.startsWith('sensor.'))
    boiler.floorHeating = {
      entityId: source,
      active: typeof rule.active === 'string' ? rule.active.trim().slice(0, 120) : '',
    }
  else boiler.floorHeating = { entityId: source }
}

/**
 * 规整当前草稿里已有的 `environment.heatingBoilers`（不新建条目）。
 *
 * 由 `ensureItemCollections` 在进入壁挂炉会话时调用；首次渲染也会再次兜底调用。
 */
export function normalizeHeatingBoilerBindings(editorHost: BoilerEditorHost): void {
  if (editorHost?.deviceKind !== 'heating-boiler') return
  const environment = (editorHost.draftProperties.environment ??= {}) as BoilerEnvironment
  if (environment.heatingBoilers === undefined) return
  if (!Array.isArray(environment.heatingBoilers)) {
    environment.heatingBoilers = []
    return
  }
  const fallbackFloorId = currentFloorId(editorHost)
  environment.heatingBoilers = environment.heatingBoilers.filter(
    (boiler): boiler is BoilerBinding => Boolean(boiler) && typeof boiler === 'object',
  )
  for (const boiler of environment.heatingBoilers)
    normalizeBoilerBinding(editorHost, boiler, String(boiler.floorId || fallbackFloorId), environment)
}

/** 取本层的壁挂炉绑定记录（不存在时返回 null）。 */
function boilerBindingFor(environment: BoilerEnvironment, floorId: string): BoilerBinding | null {
  const boilers = Array.isArray(environment.heatingBoilers) ? environment.heatingBoilers : []
  return boilers.find((boiler) => String(boiler.floorId || '') === floorId) || null
}

/** 取或补建本层的壁挂炉绑定记录（完整 `APPLIANCE_FIELDS` 形状）。 */
function ensureBoilerBinding(
  editorHost: BoilerEditorHost,
  environment: BoilerEnvironment,
  floorId: string,
): BoilerBinding {
  const existing = boilerBindingFor(environment, floorId)
  if (existing) return normalizeBoilerBinding(editorHost, existing, floorId, environment)
  const models = floorBoilerModels(editorHost, floorId)
  const firstModel = models[0]
  const created: BoilerBinding = {
    id: ensureUniqueBoilerId(environment, floorId),
    floorId,
    modelId: firstModel?.id ? String(firstModel.id) : '',
    label: String(firstModel?.name || BOILER_COPY.label),
    entityId: '',
    deviceId: '',
    deviceName: '',
    icon: 'mdi:water-boiler',
    size: 56,
    iconSize: 24,
    hitSize: 64,
    visible: true,
    clickAction: 'focus',
    heatingPanelStyle: 'thermostat',
    underfloorHeating: true,
    extraControls: [],
    extraDevices: [],
  }
  environment.heatingBoilers = [
    ...(Array.isArray(environment.heatingBoilers) ? environment.heatingBoilers : []),
    created,
  ]
  return created
}

/**
 * 渲染「采暖」段并返回当前可编辑的绑定记录；无存量绑定且无壁挂炉模型时返回 null。
 */
export function renderBoilerSection(deps: BoilerSectionDeps): BoilerBinding | null {
  if (deps.editorHost.deviceKind !== 'heating-boiler') return null
  const sectionElement = deps.createConfigSection('采暖')
  const context = resolveBoilerContext(deps.editorHost)
  if (!context.boiler) {
    sectionElement.append(
      deps.editorHost.createElement(
        'p',
        'i3d-note',
        '当前楼层还没有取暖壁挂炉模型。请先在户型图中添加取暖壁挂炉模型，再配置主实体与附加功能。',
      ),
    )
    deps.createConfigRow(sectionElement)
    return null
  }
  const { environment, floorId, boiler } = context
  appendModelRow(deps, sectionElement, environment, floorId, boiler)
  appendPrimaryEntityRow(deps, sectionElement, environment, floorId, boiler)
  appendDeviceBindingRow(deps, sectionElement, environment, floorId, boiler)
  appendUnderfloorToggle(deps, sectionElement, environment, floorId, boiler)
  appendPanelStyleRow(deps, sectionElement, environment, floorId, boiler)
  deps.createConfigRow(sectionElement)
  appendFloorHeatingSection({
    editorHost: deps.editorHost as any,
    item: boiler as any,
    refreshEditorPreview: deps.refreshEditorPreview,
    createConfigSection: deps.createConfigSection,
    createSettingRow: deps.createSettingRow,
    createSelectRow: deps.createSelectRow,
  })
  return boiler
}

function resolveBoilerContext(editorHost: BoilerEditorHost): {
  environment: BoilerEnvironment
  floorId: string
  boiler: BoilerBinding | null
} {
  const environment = (editorHost.draftProperties.environment ??= {}) as BoilerEnvironment
  normalizeHeatingBoilerBindings(editorHost)
  const floorId = currentFloorId(editorHost)
  const existing = boilerBindingFor(environment, floorId)
  if (existing)
    return { environment, floorId, boiler: normalizeBoilerBinding(editorHost, existing, floorId, environment) }
  if (!floorBoilerModels(editorHost, floorId).length) return { environment, floorId, boiler: null }
  return { environment, floorId, boiler: ensureBoilerBinding(editorHost, environment, floorId) }
}

/** 采暖模型行：只列本层 `type === 'heating-boiler'` 的模型。 */
function appendModelRow(
  deps: BoilerSectionDeps,
  sectionElement: HTMLElement,
  environment: BoilerEnvironment,
  floorId: string,
  boiler: BoilerBinding,
): void {
  const { editorHost, createSettingRow, refreshEditorPreview } = deps
  const models = floorBoilerModels(editorHost, floorId)
  const selectedModel = models.find((model) => String(model.id || '') === String(boiler.modelId || ''))
  const currentLabel = selectedModel
    ? modelLabel(selectedModel)
    : boiler.modelId
      ? String(boiler.modelId)
      : '请选择采暖模型'
  const pickerRow = bindPickerRow(editorHost as any, createSettingRow as any)
  pickerRow({
    rowContainer: sectionElement,
    rowLabel: '采暖模型',
    currentLabel,
    disabled: !models.length,
    onOpen(trigger) {
      openBoilerModelPicker(deps, trigger, environment, floorId, boiler, models)
    },
  })
  if (!models.length)
    sectionElement.append(
      editorHost.createElement('p', 'i3d-note', '请先在户型图中添加取暖壁挂炉模型，再选择采暖模型。'),
    )
  void refreshEditorPreview
}

function openBoilerModelPicker(
  deps: BoilerSectionDeps,
  _trigger: HTMLElement,
  environment: BoilerEnvironment,
  floorId: string,
  boiler: BoilerBinding,
  models: BoilerModel[],
): void {
  const { editorHost, refreshEditorPreview } = deps
  const pickerGeneration = ++editorHost.pickerGeneration
  editorHost.errorMessageElement.textContent = ''
  editorHost.pickerHandle?.close?.()
  const ownerDocument = editorHost.editorDialogElement?.ownerDocument || globalThis.document
  const pickerHandle = openConfigurationPicker({
    document: ownerDocument,
    title: '选择采暖模型',
    kicker: 'HEATING BOILER',
    unit: '模型',
    description: '选择本层的取暖壁挂炉模型，它决定壁挂炉在 3D 场景中的位置。',
    selectedId: String(boiler.modelId || ''),
    emptyMessage: '当前楼层没有取暖壁挂炉模型。',
    sections: [
      {
        label: '取暖壁挂炉模型',
        options: models.map((model) => ({
          id: String(model.id),
          label: modelLabel(model),
          detail: model.type === 'heating-boiler' ? undefined : String(model.type || ''),
          wrapLabel: true,
        })),
      },
    ],
    onSelect(pickedModelId: string) {
      if (editorHost.isDisposed || !editorHost.isAccessAllowed || pickerGeneration !== editorHost.pickerGeneration)
        throw new Error('该配置已变更，请重新选择。')
      const pickedModel = models.find((model) => String(model.id) === pickedModelId)
      if (!pickedModel?.id) return
      const liveBoiler = ensureBoilerBinding(editorHost, environment, floorId)
      const previousLabel = liveBoiler.label
      liveBoiler.modelId = String(pickedModel.id)
      liveBoiler.floorId = floorId
      if (!previousLabel || previousLabel === BOILER_COPY.label)
        liveBoiler.label = String(pickedModel.name || BOILER_COPY.label)
      refreshEditorPreview()
      deps.renderPanel()
    },
    onClose() {
      if (editorHost.pickerHandle === pickerHandle) editorHost.pickerHandle = null
    },
  })
  editorHost.isDisposed || !editorHost.isAccessAllowed || pickerGeneration !== editorHost.pickerGeneration
    ? pickerHandle.close()
    : (editorHost.pickerHandle = pickerHandle)
}

/** 主实体行：只允许 `climate.*`（后端同口径，选错域会 422）。 */
function appendPrimaryEntityRow(
  deps: BoilerSectionDeps,
  sectionElement: HTMLElement,
  environment: BoilerEnvironment,
  floorId: string,
  boiler: BoilerBinding,
): void {
  const { editorHost, createSettingRow } = deps
  const primaryEntityButton = editorHost.createButton(
    catalogEntityLabel(editorHost, boiler.entityId) || (boiler.entityId ? '已绑定实体' : BOILER_COPY.pickPrimaryEntity),
    () => openPrimaryEntityPicker(deps, primaryEntityButton, environment, floorId, boiler),
  )
  primaryEntityButton.className = 'i3d-picker-button'
  createSettingRow(sectionElement, BOILER_COPY.pickPrimaryEntity, primaryEntityButton)
  sectionElement.append(editorHost.createElement('p', 'i3d-note', BOILER_COPY.primaryEntityHint))
}

/** 绑定设备行：支持仅绑定设备（`deviceId` + `deviceName`）后由附加功能驱动。 */
function appendDeviceBindingRow(
  deps: BoilerSectionDeps,
  sectionElement: HTMLElement,
  environment: BoilerEnvironment,
  floorId: string,
  boiler: BoilerBinding,
): void {
  const { editorHost, createSettingRow } = deps
  const deviceButton = editorHost.createButton(
    boiler.deviceName || boiler.deviceId || '选择壁挂炉设备',
    () => void openDevicePicker(deps, deviceButton, environment, floorId, boiler),
  )
  deviceButton.className = 'i3d-picker-button'
  deviceButton.title = boiler.deviceId || '选择壁挂炉设备'
  createSettingRow(sectionElement, '绑定设备', deviceButton)
  sectionElement.append(
    editorHost.createElement(
      'p',
      'i3d-note',
      '壁挂炉可绑定 climate 或 water_heater 主实体；也可以不选主实体，仅绑定设备后在附加功能中添加开关、温控等附加控制。',
    ),
  )
}

async function openDevicePicker(
  deps: BoilerSectionDeps,
  trigger: HTMLElement,
  environment: BoilerEnvironment,
  floorId: string,
  boiler: BoilerBinding,
): Promise<void> {
  const { editorHost, refreshEditorPreview } = deps
  const pickerGeneration = ++editorHost.pickerGeneration
  editorHost.errorMessageElement.textContent = ''
  try {
    if (!editorHost.pickers?.device) throw new Error('设备选择器尚未准备好，请刷新页面。')
    editorHost.pickerHandle?.close?.()
    const pickerHandle = await editorHost.pickers.device({
      trigger,
      current: boiler.deviceId || '',
      deviceKind: 'heating-boiler',
      deviceIcon: 'mdi:water-boiler',
      title: '选择壁挂炉设备',
      onSelect(deviceProfile: { deviceId?: string; name?: string } | null) {
        if (editorHost.isDisposed || !editorHost.isAccessAllowed) return
        if (pickerGeneration !== editorHost.pickerGeneration) return
        const liveBoiler = ensureBoilerBinding(editorHost, environment, floorId)
        const previousDeviceId = String(liveBoiler.deviceId || '')
        const nextDeviceId = String(deviceProfile?.deviceId || '')
        const nextName = String(deviceProfile?.name || '')
        liveBoiler.deviceId = nextDeviceId
        liveBoiler.deviceName = nextName
        if (previousDeviceId && previousDeviceId !== nextDeviceId) {
          const entityDeviceId = catalogDeviceIdOf(catalogEntityFor(editorHost, liveBoiler.entityId))
          if (liveBoiler.entityId && entityDeviceId && entityDeviceId !== nextDeviceId) liveBoiler.entityId = ''
          liveBoiler.extraControls = (liveBoiler.extraControls || []).filter(
            (control: any) =>
              control?.independent === true || !control?.sourceDeviceId || control.sourceDeviceId === nextDeviceId,
          )
          pruneFloorHeating(liveBoiler)
        }
        refreshEditorPreview()
        deps.renderPanel()
      },
    })
    editorHost.isDisposed || !editorHost.isAccessAllowed || pickerGeneration !== editorHost.pickerGeneration
      ? pickerHandle?.close?.()
      : (editorHost.pickerHandle = pickerHandle ?? null)
  } catch (pickerFailure: unknown) {
    if (editorHost.isDisposed) return
    editorHost.errorMessageElement.textContent =
      pickerFailure instanceof Error ? pickerFailure.message : String(pickerFailure)
  }
}

/** 打开实体选择器并写回绑定（单独成函数：一次点击的完整流程不该挤在渲染里）。 */
async function openPrimaryEntityPicker(
  deps: BoilerSectionDeps,
  trigger: HTMLElement,
  environment: BoilerEnvironment,
  floorId: string,
  boiler: BoilerBinding,
): Promise<void> {
  const { editorHost, refreshEditorPreview } = deps
  const pickerGeneration = ++editorHost.pickerGeneration
  editorHost.errorMessageElement.textContent = ''
  try {
    if (!editorHost.pickers?.entity) throw new Error('实体选择器尚未准备好，请刷新页面。')
    editorHost.pickerHandle?.close?.()
    const pickerHandle = await editorHost.pickers.entity({
      trigger,
      current: legacyClimateEntityId(boiler) || '',
      deviceKind: 'heating-boiler',
      title: BOILER_COPY.pickPrimaryEntity,
      onSelect(pickedEntityId: string) {
        if (editorHost.isDisposed || !editorHost.isAccessAllowed) return
        if (pickerGeneration !== editorHost.pickerGeneration) return
        const liveBoiler = ensureBoilerBinding(editorHost, environment, floorId)
        const entry = catalogEntityFor(editorHost, pickedEntityId)
        liveBoiler.entityId = pickedEntityId || ''
        liveBoiler.deviceId = catalogDeviceIdOf(entry)
        liveBoiler.deviceName = catalogEntityName(editorHost, entry)
        if (!liveBoiler.label) liveBoiler.label = liveBoiler.deviceName || BOILER_COPY.label
        // 过滤掉与主实体相同的附加功能。
        liveBoiler.extraControls = (liveBoiler.extraControls || []).filter(
          (control: any) => control.entityId !== liveBoiler.entityId,
        )
        pruneFloorHeating(liveBoiler)
        refreshEditorPreview()
        deps.renderPanel()
      },
    })
    editorHost.isDisposed || !editorHost.isAccessAllowed || pickerGeneration !== editorHost.pickerGeneration
      ? pickerHandle?.close?.()
      : (editorHost.pickerHandle = pickerHandle ?? null)
  } catch (pickerFailure: unknown) {
    if (editorHost.isDisposed) return
    editorHost.errorMessageElement.textContent =
      pickerFailure instanceof Error ? pickerFailure.message : String(pickerFailure)
  }
}

/** 地暖盘管开关：写**本层**记录，与「地面分区」检查器里的楼层开关同一语义。 */
function appendUnderfloorToggle(
  deps: BoilerSectionDeps,
  sectionElement: HTMLElement,
  environment: BoilerEnvironment,
  floorId: string,
  boiler: BoilerBinding,
): void {
  const { editorHost, createSettingRow, refreshEditorPreview } = deps
  const underfloorCheckbox = editorHost.createElement('input')
  underfloorCheckbox.type = 'checkbox'
  underfloorCheckbox.checked = boiler.underfloorHeating !== false
  underfloorCheckbox.addEventListener('change', () => {
    ensureBoilerBinding(editorHost, environment, floorId).underfloorHeating = underfloorCheckbox.checked
    refreshEditorPreview()
  })
  createSettingRow(sectionElement, BOILER_COPY.underfloorToggle, underfloorCheckbox)
}

/** 面板形态：只接受后端同枚举的两种值。 */
function appendPanelStyleRow(
  deps: BoilerSectionDeps,
  sectionElement: HTMLElement,
  environment: BoilerEnvironment,
  floorId: string,
  boiler: BoilerBinding,
): void {
  const { editorHost, createSelectRow, refreshEditorPreview } = deps
  createSelectRow(
    sectionElement,
    '面板形态',
    PANEL_STYLES,
    boiler.heatingPanelStyle || 'thermostat',
    (picked: string) => {
      const isKnown = PANEL_STYLES.some(([styleKey]) => styleKey === picked)
      ensureBoilerBinding(editorHost, environment, floorId).heatingPanelStyle = isKnown ? picked : 'thermostat'
      refreshEditorPreview()
    },
  )
}
