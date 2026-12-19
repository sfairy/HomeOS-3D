import {
  EDITOR_PICKER_PAGE_SIZES,
  editorEntityPickerInitialPage,
  editorEntityPickerPage,
} from '@/studio/shared/picker/editor-picker-pagination'
import { createEditorPickerQueries } from '@/studio/shared/picker/editor-picker-queries'
import { vacuumProfiles } from './catalog/vacuum-catalog'
import { nasProfiles } from './catalog/nas-catalog'
import { isMediaDeviceKind } from './presets'
import { matchesTemperatureHumidityEntity, ENVIRONMENT_SENSORS } from './temperature-humidity'
import type { HaEntityEntry } from '@/studio/shared/util/ha-entity'
import { alarmDeviceProfiles } from '@/studio/platform/security-alarm-profile'
import { verifyDeviceEntities } from './device-entity-verify'
import { selectableExtraEntity } from '@/studio/shared/extra-sources'
import { domElement } from '@/studio/shared/util/dom'
const DEFAULT_LIGHT_ICON = 'mdi:lightbulb-outline',
  isValidIconId = (iconId: any) => typeof iconId == 'string' && /^mdi:[a-z0-9][a-z0-9-]{0,119}$/.test(iconId),
  isAvailableRecord = (record: any) =>
    record &&
    record.disabledBy == null &&
    record.disabled_by == null &&
    record.enabled !== false &&
    !['missing', 'disabled'].includes(String(record.status || '').toLowerCase())

/** 「选择图标」的默认图标：设备种类 → MDI 名。未列出的种类回落到灯具图标。 */
const DEVICE_BUTTON_ICONS: Readonly<Record<string, string>> = Object.freeze({
  speaker: 'mdi:speaker',
  'water-heater': 'mdi:water-boiler',
  'exhaust-fan': 'mdi:fan',
  fan: 'mdi:fan',
  purifier: 'mdi:air-purifier',
  camera: 'mdi:cctv',
  lock: 'mdi:door-closed',
  vacuum: 'mdi:robot-vacuum',
  projector: 'mdi:projector',
  television: 'mdi:television',
  nas: 'mdi:nas',
  'window-opener': 'mdi:window-open',
  'door-opener': 'mdi:door-open',
  cover: 'mdi:curtains',
  climate: 'mdi:air-conditioner',
})

/** 图标选择器的标题：与上面的图标同键，文案按设备种类换词。 */
const DEVICE_ICON_PICKER_TITLES: Readonly<Record<string, string>> = Object.freeze({
  speaker: '选择智能音响按钮图标',
  'water-heater': '选择热水器按钮图标',
  'exhaust-fan': '选择排气扇按钮图标',
  fan: '选择风扇按钮图标',
  purifier: '选择空气净化器按钮图标',
  camera: '选择摄像头按钮图标',
  lock: '选择门按钮图标',
  vacuum: '选择扫地机按钮图标',
  projector: '选择投影仪按钮图标',
  television: '选择电视按钮图标',
  nas: '选择NAS按钮图标',
  'window-opener': '选择开窗器按钮图标',
  'door-opener': '选择开门器按钮图标',
  cover: '选择窗帘按钮图标',
  climate: '选择空调按钮图标',
})
/** 交互 3D 编辑器实体选择器的依赖注入。 */
type EditorPickersOptions = {
  openPicker?: (...args: any[]) => any
  fetchIcons?: (...args: any[]) => any
  getEntities?: (...args: any[]) => any[]
  /** 按实体 id 读状态（状态中枢包装后的对象）。 */
  getState?: (entityId: string) => any
  ensureEntities?: (...args: any[]) => any
  entityPickerText?: any
  elements?: any
  /** 设备类型：light / cover / vacuum…，决定可选设备目录。 */
  deviceKind?: string
  getCatalogSource?: (...args: any[]) => any
  /** 弹窗目录上下文回调：宿主返回实体/设备目录与当前 HA 来源，运行时据此清理弹窗标题前缀。 */
  getPopupCatalog?: (...args: any[]) => any
  fetchAreas?: (...args: any[]) => any
  fetchDevices?: (...args: any[]) => any
  [dependencyName: string]: any
}

function presenceDeviceProfiles(
  entities: HaEntityEntry[] = [],
  devices: any[] = [],
  lookupState: (entityId: string) => any = () => null,
) {
  const devicesById = new Map()
  for (const entityEntry of entities) {
    if (
      entityEntry.disabledBy != null ||
      entityEntry.disabled_by != null ||
      entityEntry.enabled === false ||
      ['missing', 'disabled'].includes(entityEntry.status!) ||
      !/^(binary_sensor|event)\.[a-z0-9_]+$/.test(entityEntry.entityId || '')
    )
      continue
    const deviceClass =
      entityEntry.deviceClass ||
      entityEntry.device_class ||
      entityEntry.attributes?.device_class ||
      lookupState(entityEntry.entityId!)?.attributes?.device_class
    if (
      (deviceClass && !['occupancy', 'presence', 'motion'].includes(deviceClass)) ||
      (!deviceClass &&
        !/occupancy|presence|motion|(?:^|_)pir(?:_|$)|有人|无人|移动检测|运动检测|人体检测/i.test(
          entityEntry.entityId + ' ' + (entityEntry.name || ''),
        )) ||
      ['diagnostic', 'config'].includes(entityEntry.entityCategory || entityEntry.entity_category)
    )
      continue
    const deviceId = entityEntry.deviceId || entityEntry.device_id
    if (!deviceId) continue
    const registryDevice = devices.find(
      (candidateDevice) => (candidateDevice.id || candidateDevice.deviceId) === deviceId,
    )
    registryDevice?.disabledBy != null ||
      registryDevice?.disabled_by != null ||
      (devicesById.has(deviceId) ||
        devicesById.set(deviceId, {
          deviceId: deviceId,
          name:
            registryDevice?.nameByUser ||
            registryDevice?.name_by_user ||
            registryDevice?.name ||
            entityEntry.name ||
            deviceId,
          entities: [] as any[],
        }),
      devicesById.get(deviceId).entities.push({
        entityId: entityEntry.entityId,
        name: entityEntry.name || '未命名实体',
        rank: deviceClass === 'occupancy' || deviceClass === 'presence' ? 0 : deviceClass === 'motion' ? 1 : 2,
      }))
  }
  return [...devicesById.values()].map((profile) => ({
    ...profile,
    entities: profile.entities.sort(
      (leftEntity: any, rightEntity: any) =>
        leftEntity.rank - rightEntity.rank || leftEntity.entityId.localeCompare(rightEntity.entityId),
    ),
  }))
}
/** `television-power` / `projector-power`：去掉后缀仍是已知媒体设备种类。 */
function isMediaPowerEntityKind(deviceKind: string) {
  return deviceKind.endsWith('-power') && isMediaDeviceKind(deviceKind.slice(0, -'-power'.length))
}

const ENTITY_PICKER_DEVICE_WORDING: Readonly<Record<string, { title: string; emptyText: string }>> = Object.freeze({
  weather: {
    title: '绑定天气实体',
    emptyText: '没有匹配的天气实体，请检查搜索条件，并确认 Home Assistant 已接入并启用 weather 实体',
  },
  'security-alarm': {
    title: '选择报警传感器',
    emptyText: '没有匹配的实体，请检查搜索条件或 Home Assistant 的实体列表',
  },
  'bath-heater': {
    title: '选择浴霸主实体（可不选）',
    emptyText: '没有匹配的浴霸主实体（climate 或 fan），可返回直接绑定设备并选择附加功能',
  },
  'device-status': {
    title: '选择状态实体',
    emptyText: '没有符合条件的状态实体，请检查搜索条件及当前设备的实体列表',
  },
  airer: {
    title: '选择晾衣架升降实体',
    emptyText: '没有匹配的晾衣架升降实体，请检查 cover 实体及搜索条件',
  },
  'window-opener': {
    title: '选择开窗器实体',
    emptyText: '没有匹配的开窗器，请检查 cover 实体及搜索条件',
  },
  // 开门器允许 cover 与 switch，文案里必须同时点名，否则用 switch 的人会以为「没有匹配的实体」是设备没接入，而不是筛选口径不同。
  'door-opener': {
    title: '选择开门器实体',
    emptyText: '没有匹配的开门器，请检查 cover 或 switch 实体及搜索条件',
  },
  'water-heater': {
    title: '选择热水器实体',
    emptyText: '没有匹配的热水器（water_heater）实体，请先在 Home Assistant 接入设备',
  },
  'heating-boiler': {
    title: '选择采暖主实体（climate 或 water_heater）',
    emptyText: '没有匹配的 climate 或 water_heater 主实体，可返回直接绑定设备并选择附加功能',
  },
  fan: {
    title: '选择风扇主实体（可不选）',
    // 风扇 / 净化器都允许「不选主实体，直接绑设备 + 选附加功能」。
    emptyText: '没有标准 fan 主实体，可返回直接绑定设备并选择附加功能。',
  },
  purifier: {
    title: '选择空气净化器实体',
    emptyText: '没有标准 fan 主实体，可返回直接绑定设备并选择附加功能。',
  },
  'exhaust-fan': {
    title: '选择排气扇主实体（switch 或 fan）',
    emptyText: '没有匹配的 switch 或 fan 主实体，请确认该设备下已启用相关实体',
  },
  camera: {
    title: '选择摄像头实体',
    emptyText: '没有匹配的摄像头实体，请先在 Home Assistant 接入设备',
  },
  presence: {
    title: '选择人在传感器',
    emptyText: '没有匹配的人在传感器或移动事件，请先在 Home Assistant 接入设备',
  },
  vacuum: {
    title: '选择扫地机实体',
    emptyText: '没有匹配的扫地机实体，请检查 vacuum 实体及搜索条件',
  },
  'vacuum-map': {
    title: '选择扫地机地图',
    emptyText: '没有匹配的扫地机地图实体，请检查 camera 或 image 实体及搜索条件',
  },
  'vacuum-room': {
    title: '选择房间快捷指令',
    emptyText: '没有匹配的快捷指令实体，请检查搜索条件或 Home Assistant 的实体列表',
  },
  nas: {
    title: '选择 NAS 指示灯状态实体（旧版兼容）',
    emptyText: '没有匹配的开关或二元传感器',
  },
  // 媒体设备（电视 / 投影仪）按种类各给一份文案：两者共用弹窗与绑定流程，但一个看屏幕、一个只看指示灯，说成「电视」会让投影仪用户找不到入口。
  television: {
    title: '选择电视媒体实体（Apple TV）',
    emptyText: '没有匹配的媒体播放器，请先在 Home Assistant 接入 Apple TV',
  },
  projector: {
    title: '选择投影仪媒体实体',
    emptyText: '没有匹配的媒体播放器，请先在 Home Assistant 接入投影仪',
  },
  'television-power': {
    title: '选择电视电源状态',
    emptyText: '没有匹配的电源状态实体',
  },
  'projector-power': {
    title: '选择投影仪电源状态',
    emptyText: '没有匹配的电源状态实体',
  },
})

/** 同一分区内按用途挑实体的「角色」文案；顺序即优先级（与一致）。`beforeDeviceKind` 的两个门锁角色必须排在设备种类**之前**：门锁分区的`deviceKind` 也是 `device-status`，排后面会让它拿到通用状态文案。 */
const ENTITY_PICKER_ROLE_WORDING: ReadonlyArray<{
  flag: string
  title: string
  emptyText: string
  beforeDeviceKind?: boolean
}> = Object.freeze([
  {
    flag: 'isLockDoorEntity',
    title: '选择门状态传感器',
    emptyText: '没有匹配的门状态传感器，请检查设备的门/开合实体',
    beforeDeviceKind: true,
  },
  {
    flag: 'isLockBatteryEntity',
    title: '选择电量传感器',
    emptyText: '没有匹配的电量传感器，请检查设备的 battery 实体',
    beforeDeviceKind: true,
  },
  {
    flag: 'isComputerPowerEntity',
    title: '选择电脑电源开关',
    emptyText: '没有匹配的 switch 或 input_boolean 电源开关',
  },
  {
    flag: 'isSpeakerEntity',
    title: '选择智能音响媒体实体',
    emptyText: '没有匹配的 media_player 实体，请先在 Home Assistant 接入音响',
  },
  {
    flag: 'isCoverEntity',
    title: '选择窗帘实体',
    emptyText: '没有匹配的窗帘',
  },
  {
    flag: 'isClimateEntity',
    title: '选择空调实体',
    emptyText: '没有匹配的空调',
  },
])

/** 解析实体选择器文案。`flags` 里的键就是调用点上那几个 `isXxxEntity` 判定，值为 `true` 时命中对应角色分支。 */
function entityPickerWording(options: {
  deviceKind?: string
  environmentSensorKey?: string | null
  flags?: Record<string, boolean>
}): { title: string; emptyText: string } {
  const environmentSensorKey = options.environmentSensorKey
  if (environmentSensorKey) {
    const environmentSensorLabel = ENVIRONMENT_SENSORS.find(
      (environmentSensor) => environmentSensor.key === environmentSensorKey,
    )?.label
    if (environmentSensorLabel)
      return {
        title: '选择' + environmentSensorLabel + '实体',
        emptyText: '没有匹配的' + environmentSensorLabel + '传感器，请检查 Home Assistant 的实体类型或名称',
      }
  }
  const flags = options.flags || {}
  for (const roleWording of ENTITY_PICKER_ROLE_WORDING)
    if (roleWording.beforeDeviceKind && flags[roleWording.flag])
      return { title: roleWording.title, emptyText: roleWording.emptyText }
  const deviceWording = ENTITY_PICKER_DEVICE_WORDING[options.deviceKind || '']
  if (deviceWording) return deviceWording
  for (const roleWording of ENTITY_PICKER_ROLE_WORDING)
    if (!roleWording.beforeDeviceKind && flags[roleWording.flag])
      return { title: roleWording.title, emptyText: roleWording.emptyText }
  // 兜底：不再给「灯光或开关」这种只对单一分区成立的文案。
  return {
    title: '选择灯光实体',
    emptyText: '没有符合条件的状态实体，请检查搜索条件及当前设备的实体列表',
  }
}

export function createInteraction3dEditorPickers({
  openPicker: openPicker,
  fetchIcons: fetchIcons,
  getEntities: getEntities,
  getState: getState = () => null,
  ensureEntities: ensureEntities,
  entityPickerText: entityPickerText,
  entityPickerLabel: entityPickerLabel,
  elements: elements,
  deviceKind: deviceKind = 'light',
  getCatalogSource: getCatalogSource,
  getPopupCatalog: getPopupCatalog,
  fetchAreas: fetchAreas = async () => {
    const areasResponse = await fetch('/api/v1/ha/areas')
    if (!areasResponse.ok) throw new Error('房间目录暂时不可用')
    return (await areasResponse.json()).items || []
  },
  fetchDevices: fetchDevices = async () => {
    const devicesResponse = await fetch('/api/v1/ha/devices')
    if (!devicesResponse.ok) throw new Error('设备目录暂时不可用，请稍后重试。')
    return (await devicesResponse.json()).items || []
  },
}: EditorPickersOptions) {
  let deviceVerifyAbort: AbortController | null = null
  const buildEntityCatalog = () =>
    getEntities!().map((entity) => {
      const entityState = getState(entity.entityId),
        latestEntityState = entityState?.newState || entityState
      return {
        ...entity,
        attributes: {
          ...entity.attributes,
          ...latestEntityState?.attributes,
        },
      }
    })
  async function loadDeviceProfiles() {
    const [deviceRecords, areaRecords] = await Promise.all([fetchDevices(), fetchAreas().catch(() => null)]),
      areaNamesById = new Map(
        (areaRecords || []).map((areaRecord: any) => [areaRecord.areaId || areaRecord.id, areaRecord.name]),
      ),
      platformsByDeviceId = new Map()
    for (const entityRecord of getEntities!()) {
      if (!isAvailableRecord(entityRecord)) continue
      const entityDeviceId = entityRecord.deviceId || entityRecord.device_id
      entityDeviceId &&
        entityRecord.platform &&
        (platformsByDeviceId.has(entityDeviceId) || platformsByDeviceId.set(entityDeviceId, new Set()),
        platformsByDeviceId.get(entityDeviceId).add(entityRecord.platform))
    }
    return deviceRecords.filter(isAvailableRecord).map((deviceRecord: any) => ({
      ...deviceRecord,
      integrationName:
        [...(platformsByDeviceId.get(deviceRecord.deviceId || deviceRecord.id) || [])].sort().join('、') || '未知集成',
      roomName:
        areaNamesById.get(deviceRecord.areaId || deviceRecord.area_id) ||
        (deviceRecord.areaId || deviceRecord.area_id ? '房间名称暂不可用' : '未分配房间'),
    }))
  }
  function resolveRoomName(targetDevice: any, targetDeviceList: any) {
    return (
      targetDeviceList.find((roomEntry: any) => (roomEntry.deviceId || roomEntry.id) === targetDevice.deviceId)
        ?.roomName || '未分配房间'
    )
  }
  function resolveIntegrationName(integrationDevice: any, integrationDeviceList: any) {
    return (
      integrationDeviceList.find(
        (integrationEntry: any) => (integrationEntry.deviceId || integrationEntry.id) === integrationDevice.deviceId,
      )?.integrationName || '未知集成'
    )
  }
  const formatDeviceDetail = (deviceProfile: any) =>
    '房间：' + deviceProfile.roomName + ' · 集成：' + deviceProfile.integrationName
  function createDeviceOption(optionProfile: any, currentValue: any, kindLabel = '设备') {
    const optionElement = elements.createEditorEntityPickerOption(optionProfile, currentValue),
      kindElement = optionElement.querySelector?.('.inspector-entity-kind'),
      idElement = optionElement.querySelector?.('.inspector-entity-id')
    return (
      kindElement && (kindElement.textContent = '[' + kindLabel + '] '),
      idElement && (idElement.textContent = formatDeviceDetail(optionProfile)),
      optionElement
    )
  }
  function createCurrentDeviceOption(currentProfile: any) {
    const currentElement = elements.createEditorPickerCurrentEntity(currentProfile),
      currentIdElement = currentElement.querySelector?.('.editor-paged-picker-current-entity-id')
    return (
      currentIdElement && currentProfile && (currentIdElement.textContent = formatDeviceDetail(currentProfile)),
      currentElement
    )
  }
  /** 「整台设备 → 多实体」类绑定（扫地机 / NAS）共用同一套选择器：载入设备目录、把 profile 摊成下拉项（名称/房间/集成/实体 ID 都可搜）、选中后回传整份 profile。域、图标、文案、清除按钮文案与选项名装饰全部由调用方传入，两份原本逐行相同的流程只保留一份。 */
  async function openDeviceProfileEntityPicker({
    listProfiles: listDeviceProfiles,
    formatOptionName: formatDeviceOptionName,
    domain: deviceDomain,
    icon: deviceIcon,
    title: pickerTitle,
    subtitle: pickerSubtitle,
    searchPlaceholder: pickerSearchPlaceholder,
    emptyText: pickerEmptyText,
    clearLabel: pickerClearLabel,
    renderItemSuffix: deviceKindSuffix,
    trigger: pickerTrigger,
    current: currentDeviceId = '',
    onSelect: onDeviceSelect,
  }: any) {
    await ensureEntities!()
    const deviceList = await loadDeviceProfiles()
    if (!pickerTrigger.isConnected) return null
    const deviceProfiles = listDeviceProfiles(getEntities!(), deviceList),
      deviceOptions = deviceProfiles.map((deviceProfile: any) => ({
        entityId: deviceProfile.deviceId,
        name: formatDeviceOptionName(deviceProfile),
        roomName: resolveRoomName(deviceProfile, deviceList),
        integrationName: resolveIntegrationName(deviceProfile, deviceList),
        domain: deviceDomain,
        icon: deviceIcon,
      }))
    return openPicker!({
      kind: 'entity',
      title: pickerTitle,
      subtitle: pickerSubtitle,
      searchPlaceholder: pickerSearchPlaceholder,
      triggerButton: pickerTrigger,
      pageSize: EDITOR_PICKER_PAGE_SIZES.entity,
      itemClass: 'entity-list',
      emptyText: pickerEmptyText,
      getPage: ({ query: deviceQuery, page: devicePage }: any) =>
        editorEntityPickerPage(
          deviceOptions.filter((deviceOption: any) =>
            (
              deviceOption.name +
              ' ' +
              (deviceOption.roomName || '') +
              ' ' +
              (deviceOption.integrationName || '') +
              ' ' +
              deviceOption.entityId
            )
              .toLowerCase()
              .includes(String(deviceQuery || '').toLowerCase()),
          ),
          devicePage,
          null,
        ),
      renderSelectedContent: () => [
        createCurrentDeviceOption(deviceOptions.find((deviceOption: any) => deviceOption.entityId === currentDeviceId)),
      ],
      renderSelectedActions: () => [elements.editorPickerClearAction(pickerClearLabel, !currentDeviceId)],
      renderItem: (deviceOptionItem: any) => createDeviceOption(deviceOptionItem, currentDeviceId, deviceKindSuffix),
      onSelect: (selectedDeviceId: any) => {
        const selectedDeviceProfile = deviceProfiles.find(
          (matchedDeviceProfile: any) => matchedDeviceProfile.deviceId === selectedDeviceId,
        )
        ;(!selectedDeviceId || selectedDeviceProfile) &&
          onDeviceSelect(selectedDeviceProfile ? structuredClone(selectedDeviceProfile) : null)
      },
    })
  }
  return {
    /** 独立 HA 实体多选（上游 `pickers.extraEntities`）。直接选实体、不需要设备归属；选中后由调用方写成 `independent: true` 的附加卡片。 */
    async extraEntities({
      trigger: entityTrigger,
      title: entityPickerTitle = '添加独立实体',
      subtitle: entityPickerSubtitle = '无需设备归属，直接选择弹窗要展示的 HA 实体',
      entityFilter: entityFilterFn = (_entity: any) => true,
      valid: selectionValid = () => true,
      onSelect: onEntitiesSelect = (_ids: string[], _catalog?: any[]) => {},
    }: any) {
      await ensureEntities!()
      if (!entityTrigger?.isConnected) return null
      const entities = buildEntityCatalog().filter(
        (entity) => selectableExtraEntity(entity as never) && entity.entityId && entityFilterFn(entity),
      )
      const dialog = document.createElement('dialog')
      dialog.className = 'editor-paged-picker-dialog editor-extra-entity-picker'
      const card = domElement(document, 'div', 'editor-paged-picker-card with-toolbar is-multiple')
      const heading = domElement(document, 'div', 'editor-paged-picker-heading')
      const headingCopy = domElement(document, 'div', 'editor-paged-picker-heading-copy has-subtitle')
      headingCopy.append(
        domElement(document, 'strong', null, entityPickerTitle),
        domElement(document, 'span', null, entityPickerSubtitle),
      )
      const closeButton = domElement(document, 'button', 'editor-paged-picker-close', '×')
      closeButton.type = 'button'
      closeButton.setAttribute('aria-label', '关闭')
      heading.append(headingCopy, closeButton)
      const toolbar = domElement(document, 'div', 'editor-paged-picker-toolbar')
      const searchLabel = domElement(document, 'label', 'editor-paged-picker-search')
      const searchInput = document.createElement('input')
      searchInput.type = 'search'
      searchInput.placeholder = '搜索实体名称或 ID'
      searchInput.autocomplete = 'off'
      searchLabel.append(searchInput)
      toolbar.append(searchLabel)
      const list = domElement(document, 'div', 'editor-paged-picker-items entity-list')
      list.setAttribute('role', 'group')
      list.setAttribute('aria-multiselectable', 'true')
      const footer = domElement(document, 'div', 'editor-paged-picker-footer')
      const counter = domElement(document, 'span', 'editor-paged-picker-status', '已选 0 项')
      const actions = domElement(document, 'div', 'editor-paged-picker-pagination')
      const cancelButton = domElement(document, 'button', '', '取消')
      cancelButton.type = 'button'
      const confirmButton = domElement(document, 'button', '', '确认添加')
      confirmButton.type = 'button'
      actions.append(cancelButton, confirmButton)
      footer.append(counter, actions)
      card.append(heading, toolbar, list, footer)
      dialog.append(card)
      document.body.append(dialog)
      const selectedIds = new Set<string>()
      const renderList = () => {
        const query = searchInput.value.trim().toLowerCase()
        list.replaceChildren()
        const matches = query
          ? entities.filter((entity) => ((entity.name || '') + ' ' + entity.entityId).toLowerCase().includes(query))
          : entities
        if (!matches.length) {
          list.append(domElement(document, 'p', 'i3d-note', query ? '没有匹配的实体。' : '没有可添加的实体。'))
        }
        for (const entity of matches) {
          const row = domElement(document, 'label', 'i3d-extra-entity-row')
          const checkbox = document.createElement('input')
          checkbox.type = 'checkbox'
          checkbox.checked = selectedIds.has(entity.entityId!)
          checkbox.setAttribute('aria-label', entity.name || '未命名实体')
          checkbox.addEventListener('change', () => {
            checkbox.checked ? selectedIds.add(entity.entityId!) : selectedIds.delete(entity.entityId!)
            counter.textContent = '已选 ' + selectedIds.size + ' 项'
            confirmButton.disabled = selectedIds.size === 0
          })
          const detail = domElement(document, 'span')
          detail.title = (entity.name || '未命名实体') + '\n' + entity.entityId
          detail.append(
            domElement(document, 'strong', '', entity.name || '未命名实体'),
            domElement(document, 'small', '', entity.entityId),
          )
          row.append(checkbox, detail)
          list.append(row)
        }
      }
      counter.textContent = '已选 0 项'
      confirmButton.disabled = true
      renderList()
      let settled = false
      const closePicker = () => {
        if (settled) return
        settled = true
        dialog.open && dialog.close()
        dialog.remove()
        entityTrigger?.setAttribute?.('aria-expanded', 'false')
      }
      searchInput.addEventListener('input', renderList)
      closeButton.addEventListener('click', closePicker)
      cancelButton.addEventListener('click', closePicker)
      dialog.addEventListener('cancel', () => closePicker())
      confirmButton.addEventListener('click', () => {
        const pickedIds = [...selectedIds]
        if (!pickedIds.length || !selectionValid()) return
        closePicker()
        // 上游 `m(s, b())`：把最新实体目录一并回传，调用方据此合并目录。
        onEntitiesSelect(pickedIds, buildEntityCatalog())
      })
      dialog.showModal?.()
      return { close: closePicker }
    },
    // 触发按钮的展示名：优先走实体所属设备名（`formatEntityPrimaryName`），没有注入格式化器时退回实体自身名称。**不回落实体 ID**：调用方会给占位文案。
    entityLabel(entity: any) {
      return entity ? entityPickerLabel?.(entity) || entity.name || '' : ''
    },
    entityCatalog: buildEntityCatalog,
    getCatalogSource: () => String(getCatalogSource?.() || ''),
    getPopupCatalog: getPopupCatalog,
    /** 按实体 id 读实时状态：调用方要取 `attributes.friendly_name`（HA 改名立即生效）。 */
    entityState(entityId: unknown) {
      const stateKey = String(entityId || '')
      return stateKey ? getState(stateKey) : null
    },
    async loadEntities() {
      return (await ensureEntities!(), buildEntityCatalog())
    },
    presenceEntities(presenceDeviceId: any) {
      return (
        presenceDeviceProfiles(getEntities!(), [], getState).find(
          (matchedPresenceProfile) => matchedPresenceProfile.deviceId === presenceDeviceId,
        )?.entities || []
      )
    },
    async device({
      trigger: deviceTrigger,
      current: currentDeviceId = '',
      deviceIcon: deviceIconName = 'mdi:devices',
      deviceKind: pickerDeviceKind = deviceKind,
      onSelect: onDeviceSelect,
      onVerifyStatus: onDeviceVerifyStatus,
      onVerifyError: onDeviceVerifyError,
      title: devicePickerTitle = '选择设备',
      deviceFilter: deviceFilterFn = (_deviceRecord: any, _deviceEntities: any[]) => true,
      allowClear: allowDeviceClear = true,
      nameLimit: deviceNameLimit = 128,
    }: any) {
      await ensureEntities!()
      const deviceProfiles = await loadDeviceProfiles()
      if (!deviceTrigger.isConnected) return null
      const deviceOptions = deviceProfiles
          .filter((deviceFilterRecord: any) =>
            deviceFilterFn(
              deviceFilterRecord,
              getEntities!().filter(
                (deviceFilterEntity) =>
                  (deviceFilterEntity.deviceId || deviceFilterEntity.device_id) ===
                  (deviceFilterRecord.deviceId || deviceFilterRecord.id),
              ),
            ),
          )
          .map((deviceProfileRecord: any) => ({
            entityId: deviceProfileRecord.deviceId || deviceProfileRecord.id,
            name:
              deviceProfileRecord.nameByUser ||
              deviceProfileRecord.name_by_user ||
              deviceProfileRecord.name ||
              deviceProfileRecord.deviceId ||
              deviceProfileRecord.id,
            roomName: deviceProfileRecord.roomName,
            integrationName: deviceProfileRecord.integrationName,
            domain: 'device',
            icon: deviceIconName,
          })),
        currentDeviceOption =
          deviceOptions.find((deviceOption: any) => deviceOption.entityId === currentDeviceId) ||
          (currentDeviceId
            ? {
                entityId: currentDeviceId,
                // 已绑定的设备不在目录里：给可行动文案，不把设备 ID 印进下拉。
                name: '当前设备未找到',
                roomName: '—',
                integrationName: '—',
                domain: 'device',
                icon: deviceIconName,
                status: 'missing',
              }
            : null)
      return openPicker!({
        kind: 'entity',
        title: devicePickerTitle,
        subtitle: '按 HA 设备归属选择相关实体。',
        searchPlaceholder: '搜索设备、房间或集成',
        triggerButton: deviceTrigger,
        pageSize: EDITOR_PICKER_PAGE_SIZES.entity,
        itemClass: allowDeviceClear ? 'entity-list' : 'entity-list i3d-extra-device-picker',
        emptyText: '暂无设备，请先同步 Home Assistant 设备目录。',
        getPage: ({ query: deviceQuery, page: devicePage }: any) =>
          editorEntityPickerPage(
            deviceOptions.filter((deviceSearchOption: any) =>
              Object.values(deviceSearchOption)
                .join(' ')
                .toLowerCase()
                .includes(String(deviceQuery || '').toLowerCase()),
            ),
            devicePage,
            null,
          ),
        renderSelectedContent: () => [createCurrentDeviceOption(currentDeviceOption)],
        renderSelectedActions: () =>
          allowDeviceClear ? [elements.editorPickerClearAction('不绑定设备', !currentDeviceId)] : [],
        renderItem: (deviceOptionItem: any) => createDeviceOption(deviceOptionItem, currentDeviceId),
        onSelect: async (selectedDeviceId: any) => {
          const selectedDeviceOption = deviceOptions.find(
            (selectedDeviceMatch: any) => selectedDeviceMatch.entityId === selectedDeviceId,
          )
          if (selectedDeviceId && !selectedDeviceOption) return
          let selectedProfile: any = null
          if (selectedDeviceOption) {
            const catalogSource = String(getCatalogSource?.() || '')
            let deviceEntities = getEntities!()
              .filter(
                (deviceEntityRecord) =>
                  (deviceEntityRecord.deviceId || deviceEntityRecord.device_id) === selectedDeviceId,
              )
              .map((deviceEntityEntry) => {
                const deviceEntityState = getState(deviceEntityEntry.entityId || deviceEntityEntry.entity_id),
                  deviceEntityLatestState = deviceEntityState?.newState || deviceEntityState
                return {
                  ...deviceEntityEntry,
                  attributes: {
                    ...deviceEntityEntry.attributes,
                    ...deviceEntityLatestState?.attributes,
                  },
                }
              })
            if (['smallcar', 'switch-console'].includes(pickerDeviceKind)) {
              deviceVerifyAbort?.abort()
              const controller = (deviceVerifyAbort = new AbortController())
              onDeviceVerifyStatus?.('正在核对设备实体…')
              let verified: any[] | null
              try {
                verified = await verifyDeviceEntities(
                  deviceEntities,
                  pickerDeviceKind,
                  catalogSource,
                  controller.signal,
                )
              } catch (verifyError: any) {
                if (!controller.signal.aborted)
                  onDeviceVerifyError?.(verifyError?.message || '设备实体核对失败，请重新选择设备。')
                return
              }
              if (controller.signal.aborted) return
              if (!verified || catalogSource !== String(getCatalogSource?.() || '')) {
                onDeviceVerifyError?.('设备状态已变化，请重新选择设备。')
                return
              }
              deviceEntities = verified
              onDeviceVerifyStatus?.('')
            }
            selectedProfile = {
              deviceId: selectedDeviceId,
              name:
                typeof selectedDeviceOption.name === 'string'
                  ? [...selectedDeviceOption.name].slice(0, deviceNameLimit).join('')
                  : '',
              entities: deviceEntities,
            }
          }
          onDeviceSelect(selectedProfile)
        },
      })
    },
    async alarm({
      trigger: alarmTrigger,
      current: currentAlarmEntityId = '',
      kind: alarmKind = 'smoke',
      role: alarmRole = 'primary',
      onSelect: onAlarmSelect,
    }: any) {
      await ensureEntities!()
      const alarmDevices = (await fetchDevices?.()) || []
      const allEntities = getEntities!() as HaEntityEntry[]
      const alarmProfiles = alarmDeviceProfiles(alarmKind, allEntities, alarmDevices)
      const recommendedIds = new Set(
        alarmProfiles.flatMap((alarmProfile: any) =>
          (alarmProfile.entities || []).map((alarmEntity: HaEntityEntry) => alarmEntity.entityId),
        ),
      )
      const isWorkStateRole = alarmRole === 'work-state'
      // 工作状态仅 sensor / binary_sensor（与后端 workStateEntityId 校验一致，不含 event）
      const domainAllow = isWorkStateRole
        ? /^(binary_sensor|sensor)\./
        : alarmKind === 'smoke'
          ? /^(binary_sensor|sensor|event)\./
          : alarmKind === 'gas'
            ? /^(binary_sensor|sensor)\./
            : /^binary_sensor\./
      const iconForKind =
        alarmKind === 'moisture'
          ? 'mdi:water-alert'
          : alarmKind === 'gas'
            ? 'mdi:fire-alert'
            : 'mdi:smoke-detector-alert'
      const toOption = (alarmEntity: HaEntityEntry, recommended: boolean) => ({
        entityId: alarmEntity.entityId,
        name: (recommended ? '★ ' : '') + (alarmEntity.name || '未命名实体'),
        roomName: '',
        integrationName: '',
        icon: iconForKind,
        domain: alarmEntity.entityId?.split('.')[0] || 'binary_sensor',
        recommended,
        entity: alarmEntity,
      })
      const recommendedOptions = alarmProfiles
        .flatMap((alarmProfile: any) =>
          (alarmProfile.entities || []).map((alarmEntity: HaEntityEntry) => ({
            ...toOption(alarmEntity, true),
            name: '★ ' + (alarmEntity.name || alarmProfile.name),
            roomName: resolveRoomName(alarmProfile, alarmDevices),
            integrationName: resolveIntegrationName(alarmProfile, alarmDevices),
            profile: alarmProfile,
          })),
        )
        .filter((option: any) => domainAllow.test(option.entityId || ''))
      const catalogOptions = allEntities
        .filter(
          (entityEntry) =>
            isAvailableRecord(entityEntry) &&
            domainAllow.test(entityEntry.entityId || '') &&
            !recommendedIds.has(entityEntry.entityId),
        )
        .map((entityEntry) => toOption(entityEntry, false))
      const alarmOptions = [...recommendedOptions, ...catalogOptions]
      const moistureTitle = alarmRole === 'spray' ? '选择淋水状态实体' : '选择浸没状态实体'
      const pickerTitle = isWorkStateRole
        ? '选择工作状态实体'
        : alarmKind === 'moisture'
          ? moistureTitle
          : alarmKind === 'gas'
            ? '选择天然气传感器实体'
            : '选择烟雾传感器实体'
      return openPicker!({
        kind: 'entity',
        title: pickerTitle,
        searchPlaceholder: '搜索设备或实体（推荐项优先）',
        triggerButton: alarmTrigger,
        pageSize: EDITOR_PICKER_PAGE_SIZES.entity,
        itemClass: 'entity-list',
        emptyText: isWorkStateRole
          ? '没有可用的工作状态实体'
          : alarmKind === 'moisture'
            ? '没有可用的水浸相关实体'
            : alarmKind === 'gas'
              ? '没有可用的天然气相关实体'
              : '没有可用的烟雾相关实体',
        getPage: ({ query: alarmQuery, page: alarmPage }: any) =>
          editorEntityPickerPage(
            alarmOptions.filter((alarmSearchOption: any) =>
              (alarmSearchOption.name + ' ' + (alarmSearchOption.roomName || '') + ' ' + alarmSearchOption.entityId)
                .toLowerCase()
                .includes(String(alarmQuery || '').toLowerCase()),
            ),
            alarmPage,
            null,
          ),
        renderSelectedContent: () => [
          elements.createEditorPickerCurrentEntity(
            alarmOptions.find((selectedOption: any) => selectedOption.entityId === currentAlarmEntityId) || {
              entityId: currentAlarmEntityId,
              name: currentAlarmEntityId,
            },
          ),
        ],
        renderSelectedActions: () => [elements.editorPickerClearAction('不绑定实体', !currentAlarmEntityId)],
        renderItem: (alarmOptionItem: any) =>
          elements.createEditorEntityPickerOption(alarmOptionItem, currentAlarmEntityId),
        onSelect: (selectedAlarmEntityId: any) => {
          const selectedOption = alarmOptions.find((option: any) => option.entityId === selectedAlarmEntityId)
          onAlarmSelect(selectedOption?.profile || null, selectedOption?.entity || null)
        },
      })
    },
    async presence({
      trigger: presenceTrigger,
      current: currentPresenceDeviceId = '',
      onSelect: onPresenceSelect,
    }: any) {
      await ensureEntities!()
      const presenceDevices = await loadDeviceProfiles()
      if (!presenceTrigger.isConnected) return null
      const presenceProfiles = presenceDeviceProfiles(getEntities!(), presenceDevices, getState),
        presenceOptions = presenceProfiles.map((presenceProfile) => ({
          entityId: presenceProfile.deviceId,
          name: presenceProfile.name,
          roomName: resolveRoomName(presenceProfile, presenceDevices),
          integrationName: resolveIntegrationName(presenceProfile, presenceDevices),
          icon: 'mdi:motion-sensor',
          domain: 'binary_sensor',
        }))
      return openPicker!({
        kind: 'entity',
        title: '选择人体传感器设备',
        subtitle: '按设备匹配人在或移动检测实体；多实体可在设备内选择。',
        searchPlaceholder: '搜索设备名称、房间或集成',
        triggerButton: presenceTrigger,
        pageSize: EDITOR_PICKER_PAGE_SIZES.entity,
        itemClass: 'entity-list',
        emptyText: '没有找到可用的人体传感器设备；无设备归属的模板实体可手动绑定。',
        getPage: ({ query: presenceQuery, page: presencePage }: any) =>
          editorEntityPickerPage(
            presenceOptions.filter((presenceSearchOption) =>
              (
                presenceSearchOption.name +
                ' ' +
                (presenceSearchOption.roomName || '') +
                ' ' +
                (presenceSearchOption.integrationName || '') +
                ' ' +
                presenceSearchOption.entityId
              )
                .toLowerCase()
                .includes(String(presenceQuery || '').toLowerCase()),
            ),
            presencePage,
            null,
          ),
        renderSelectedContent: () => [
          createCurrentDeviceOption(
            presenceOptions.find((selectedOption) => selectedOption.entityId === currentPresenceDeviceId),
          ),
        ],
        renderSelectedActions: () => [elements.editorPickerClearAction('不绑定设备', !currentPresenceDeviceId)],
        renderItem: (presenceOptionItem: any) => createDeviceOption(presenceOptionItem, currentPresenceDeviceId),
        onSelect: (selectedPresenceDeviceId: any) => {
          const selectedPresenceDevice = presenceProfiles.find(
            (matchedProfile) => matchedProfile.deviceId === selectedPresenceDeviceId,
          )
          ;(!selectedPresenceDeviceId || selectedPresenceDevice) &&
            onPresenceSelect(selectedPresenceDevice ? structuredClone(selectedPresenceDevice) : null)
        },
      })
    },
    async vacuum({ trigger: vacuumTrigger, current: currentVacuumDeviceId = '', onSelect: onVacuumSelect }: any) {
      return openDeviceProfileEntityPicker({
        listProfiles: vacuumProfiles,
        formatOptionName: (vacuumProfile: any) => vacuumProfile.name,
        domain: 'vacuum',
        icon: 'mdi:robot-vacuum',
        title: '选择扫地机设备',
        subtitle: '自动识别主实体、地图和相关状态；支持多台设备独立配置。',
        searchPlaceholder: '搜索设备名称、房间或集成',
        emptyText: '没有找到扫地机，请先在 Home Assistant 中接入设备并启用 vacuum 实体。',
        clearLabel: '不绑定设备',
        renderItemSuffix: '设备',
        trigger: vacuumTrigger,
        current: currentVacuumDeviceId,
        onSelect: onVacuumSelect,
      })
    },
    async nas({ trigger: nasTrigger, current: currentNasDeviceId = '', onSelect: onNasSelect }: any) {
      return openDeviceProfileEntityPicker({
        listProfiles: nasProfiles,
        formatOptionName: (nasProfile: any) =>
          nasProfile.name +
          ' · ' +
          (nasProfile.metrics.length ? nasProfile.metrics.length + ' 项状态' : '暂无状态指标'),
        domain: 'sensor',
        icon: 'mdi:nas',
        title: '选择 NAS 数据来源',
        subtitle: '选择整台 NAS，自动匹配它的状态实体。',
        searchPlaceholder: '搜索 NAS 名称、房间或集成',
        emptyText: '未找到飞牛、群晖或绿联设备。请确认 Home Assistant 已接入对应集成，并在 HomeOS 同步设备目录。',
        clearLabel: '不使用数据来源',
        renderItemSuffix: 'NAS',
        trigger: nasTrigger,
        current: currentNasDeviceId,
        onSelect: onNasSelect,
      })
    },
    icon({
      trigger: iconTrigger,
      current: currentIcon,
      onSelect: onIconSelect,
      deviceKind: resolvedDeviceKind = deviceKind,
    }: any) {
      return (
        (currentIcon ||= DEVICE_BUTTON_ICONS[resolvedDeviceKind] || DEFAULT_LIGHT_ICON),
        openPicker!({
          kind: 'icon',
          title: DEVICE_ICON_PICKER_TITLES[resolvedDeviceKind] || '选择灯光按钮图标',
          searchPlaceholder: '搜索图标名称',
          triggerButton: iconTrigger,
          pageSize: EDITOR_PICKER_PAGE_SIZES.icon,
          emptyText: '没有匹配的图标',
          itemClass: 'icon-grid',
          async getPage({ query: iconQuery, page: iconPage, pageSize: iconPageSize }: any) {
            const iconsResponse = await fetchIcons!(iconQuery, iconPageSize, (iconPage - 1) * iconPageSize)
            return {
              items: iconsResponse.items || [],
              total: Number(iconsResponse.total) || 0,
            }
          },
          renderSelectedActions: () => [elements.createEditorPickerCurrentIcon(currentIcon || DEFAULT_LIGHT_ICON)],
          renderItem: (iconOption: any) =>
            elements.createIconPickerOption(iconOption, currentIcon, 'editorPickerValue'),
          onSelect: (selectedIconId: any) => {
            isValidIconId(selectedIconId) && onIconSelect(selectedIconId)
          },
        })
      )
    },
    async entity({
      trigger: entityTrigger,
      current: currentEntityId = '',
      onSelect: onEntitySelect,
      deviceKind: entityDeviceKind = deviceKind,
      domain: entityDomainName,
      entityFilter: entityCandidateFilter,
      title: entityPickerTitle,
    }: any) {
      const isSpeakerEntity = entityDeviceKind === 'speaker',
        isDeviceStatusEntity = entityDeviceKind === 'device-status',
        isLockDoorEntity = entityDeviceKind === 'lock-door',
        isLockBatteryEntity = entityDeviceKind === 'lock-battery',
        // 媒体设备的「媒体实体」与「电源实体」两种角色：按种类前缀判定，新增一种媒体设备只需在 profiles 里加一行，这里不用再改。
        isMediaDeviceEntity = isMediaDeviceKind(entityDeviceKind),
        isMediaPowerEntity = isMediaPowerEntityKind(entityDeviceKind),
        isComputerPowerEntity = entityDeviceKind === 'computer-power',
        environmentSensorKey = ENVIRONMENT_SENSORS.some(
          (environmentSensor) => environmentSensor.key === entityDomainName,
        )
          ? entityDomainName
          : '',
        isCoverEntity = ['cover', 'airer'].includes(entityDeviceKind) || entityDomainName === 'cover',
        isClimateEntity = !isCoverEntity && (entityDeviceKind === 'climate' || entityDomainName === 'climate'),
        isLightEntity = entityDeviceKind === 'light' && !isCoverEntity && !isClimateEntity,
        vacuumRoomDomainRank: { [domainName: string]: number } = {
          script: 2,
          button: 1,
        },
        // 报警（水浸 / 烟雾 / 天然气）实体的来源域不定：`binary_sensor` / `sensor` / `event` 都可能是触发来源，所以 dist 给的是「任意域」+ 调用方 `entityFilter` 收口。本仓暂无调用方（报警实体走 `pickers.alarm`），按 dist 补齐这条分支，避免日后接进来时静默落到链尾的 `^(light|switch)\.`（`weather` / `nas` 漏分支就是这么翻车的）。
        entityIdPattern = isComputerPowerEntity
          ? /^(switch|input_boolean)\.[a-z0-9_]+$/
          : entityDeviceKind === 'weather'
            ? /^weather\.[a-z0-9_]+$/
            : entityDeviceKind === 'security-alarm'
              ? /^[a-z_]+\.[a-z0-9_]+$/
              : entityDeviceKind === 'bath-heater'
                ? /^(climate|fan)\.[a-z0-9_]+$/
                : environmentSensorKey
                  ? /^sensor\.[a-z0-9_]+$/
                  : isLockDoorEntity
                    ? /^(binary_sensor|sensor)\.[a-z0-9_]+$/
                    : isLockBatteryEntity
                      ? /^sensor\.[a-z0-9_]+$/
                      : isDeviceStatusEntity || entityDeviceKind === 'vacuum-room'
                        ? /^[a-z_]+\.[a-z0-9_]+$/
                        : entityDeviceKind === 'water-heater'
                          ? /^water_heater\.[a-z0-9_]+$/
                          : entityDeviceKind === 'heating-boiler'
                            ? /^(?:climate|water_heater)\.[a-z0-9_]+$/
                            : entityDeviceKind === 'exhaust-fan'
                              ? /^(switch|fan)\.[a-z0-9_]+$/
                              : ['fan', 'purifier'].includes(entityDeviceKind)
                                ? /^fan\.[a-z0-9_]+$/
                                : isLightEntity || isMediaPowerEntity || entityDeviceKind === 'presence'
                                  ? /^[a-z_]+\.[a-z0-9_]+$/
                                  : entityDeviceKind === 'camera'
                                    ? /^camera\.[a-z0-9_]+$/
                                    : entityDeviceKind === 'vacuum'
                                      ? /^vacuum\.[a-z0-9_]+$/
                                      : entityDeviceKind === 'vacuum-map'
                                        ? /^(camera|image)\.[a-z0-9_]+$/
                                        : isMediaDeviceEntity || isSpeakerEntity
                                          ? /^media_player\.[a-z0-9_]+$/
                                          : entityDeviceKind === 'nas'
                                            ? /^(binary_sensor|switch|input_boolean)\.[a-z0-9_]+$/
                                            : isCoverEntity
                                              ? /^cover\.[a-z0-9_]+$/
                                              : isClimateEntity
                                                ? /^climate\.[a-z0-9_]+$/
                                                : /^(light|switch)\.[a-z0-9_]+$/,
        { editorEntityMatches: entityMatches } = createEditorPickerQueries({
          entityPickerConfig: () => ({
            recommended: (candidateEntity: any) => {
              // 天气实体一律置顶（`weather.*` 优先）。
              if (entityDeviceKind === 'weather') return candidateEntity.entityId.startsWith('weather.')
              if (entityDeviceKind === 'vacuum-room')
                return vacuumRoomDomainRank[candidateEntity.entityId.split('.')[0]] || 0
              if (isLockBatteryEntity) {
                const batteryDeviceClass =
                  candidateEntity.deviceClass ||
                  candidateEntity.device_class ||
                  candidateEntity.attributes?.device_class ||
                  getState(candidateEntity.entityId)?.attributes?.device_class
                if (batteryDeviceClass === 'battery') return 2
                const batteryEntityId = String(candidateEntity.entityId || '')
                return /battery|电量/i.test(batteryEntityId) || /battery|电量/i.test(String(candidateEntity.name || ''))
                  ? 1
                  : 0
              }
              return isSpeakerEntity
                ? (candidateEntity.deviceClass ||
                    candidateEntity.device_class ||
                    candidateEntity.attributes?.device_class ||
                    getState(candidateEntity.entityId)?.attributes?.device_class) === 'speaker'
                  ? 2
                  : 1
                : isLightEntity
                  ? candidateEntity.entityId.startsWith('light.')
                    ? 2
                    : candidateEntity.entityId.startsWith('switch.')
                      ? 1
                      : 0
                  : isMediaPowerEntity
                    ? ['switch.', 'media_player.', 'binary_sensor.', 'input_boolean.'].some((domainPrefix) =>
                        candidateEntity.entityId.startsWith(domainPrefix),
                      )
                      ? 1
                      : 0
                    : entityDeviceKind === 'presence'
                      ? ['occupancy', 'motion', 'presence'].includes(
                          candidateEntity.deviceClass ||
                            candidateEntity.device_class ||
                            candidateEntity.attributes?.device_class ||
                            getState(candidateEntity.entityId)?.attributes?.device_class,
                        )
                      : entityDeviceKind === 'exhaust-fan'
                        ? candidateEntity.entityId.startsWith('switch.')
                          ? 2
                          : 1
                        : entityDeviceKind === 'heating-boiler'
                          ? /^(?:climate|water_heater)\./.test(candidateEntity.entityId)
                          : candidateEntity.entityId.startsWith(
                              entityDeviceKind === 'water-heater'
                                ? 'water_heater.'
                                : ['fan', 'purifier'].includes(entityDeviceKind)
                                  ? 'fan.'
                                  : isMediaDeviceEntity || isMediaPowerEntity
                                    ? 'media_player.'
                                    : entityDeviceKind === 'presence'
                                      ? 'binary_sensor.'
                                      : isCoverEntity
                                        ? 'cover.'
                                        : isClimateEntity
                                          ? 'climate.'
                                          : entityDeviceKind === 'camera'
                                            ? 'camera.'
                                            : 'light.',
                            )
            },
          }),
          pickerEntitiesForComponentType: () =>
            buildEntityCatalog().filter(
              (filteredEntity) =>
                entityIdPattern.test(filteredEntity.entityId) &&
                (!environmentSensorKey ||
                  matchesTemperatureHumidityEntity(
                    filteredEntity,
                    environmentSensorKey,
                    getState(filteredEntity.entityId),
                  )) &&
                (!entityCandidateFilter || entityCandidateFilter(filteredEntity)),
            ),
          entityPickerText: entityPickerText,
          entityDomain: (domainEntity: any) => domainEntity.entityId.split('.')[0],
        })
      if ((await ensureEntities!(), !entityTrigger.isConnected)) return null
      const missingCurrentEntity =
          currentEntityId &&
          entityIdPattern.test(currentEntityId) &&
          !getEntities!().some((existingEntity) => existingEntity.entityId === currentEntityId)
            ? {
                entityId: currentEntityId,
                name: currentEntityId + '（当前未找到）',
              }
            : null,
        filterEntities = (searchQuery: any) => {
          const matches = entityMatches('interaction3d', searchQuery)
          return (
            missingCurrentEntity &&
              (!searchQuery ||
                entityPickerText(missingCurrentEntity)
                  .toLocaleLowerCase('zh-CN')
                  .includes(String(searchQuery).trim().toLocaleLowerCase('zh-CN'))) &&
              matches.push(missingCurrentEntity),
            matches
          )
        },
        allMatches = filterEntities(''),
        currentEntity =
          allMatches.find((matchedEntity: any) => matchedEntity.entityId === currentEntityId) ||
          (environmentSensorKey && currentEntityId
            ? {
                entityId: currentEntityId,
                name: currentEntityId + '（当前不可选，可清除后重新绑定）',
              }
            : null)
      // 标题与空态从同一份文案表取，避免两处各自维护导致错配。
      const pickerWording = entityPickerWording({
        deviceKind: entityDeviceKind,
        environmentSensorKey,
        flags: {
          isLockDoorEntity,
          isLockBatteryEntity,
          isComputerPowerEntity,
          isSpeakerEntity,
          isCoverEntity,
          isClimateEntity,
        },
      })
      return openPicker!({
        kind: 'entity',
        title: entityPickerTitle || pickerWording.title,
        searchPlaceholder: '搜索实体名称或 ID',
        triggerButton: entityTrigger,
        pageSize: EDITOR_PICKER_PAGE_SIZES.entity,
        initialPage: editorEntityPickerInitialPage(
          allMatches.findIndex((initialPageEntity: any) => initialPageEntity.entityId === currentEntityId),
          null,
        ),
        selectedText: currentEntityId || '不使用实体',
        emptyText: pickerWording.emptyText,
        itemClass: 'entity-list',
        getPage: ({ query: entityQuery, page: entityPage }: any) =>
          editorEntityPickerPage(filterEntities(entityQuery), entityPage, null),
        renderSelectedContent: () => [elements.createEditorPickerCurrentEntity(currentEntity)],
        renderSelectedActions: () => [elements.editorPickerClearAction('不使用实体', !currentEntityId)],
        renderItem: (renderedEntity: any) => elements.createEditorEntityPickerOption(renderedEntity, currentEntityId),
        onSelect: (selectedEntityId: any) => {
          const knownEntity = buildEntityCatalog().find((catalogEntity) => catalogEntity.entityId === selectedEntityId)
          ;(!selectedEntityId ||
            (!environmentSensorKey && !entityCandidateFilter && selectedEntityId === missingCurrentEntity?.entityId) ||
            (knownEntity &&
              entityIdPattern.test(selectedEntityId) &&
              (!environmentSensorKey ||
                matchesTemperatureHumidityEntity(knownEntity, environmentSensorKey, getState(selectedEntityId))) &&
              (!entityCandidateFilter || entityCandidateFilter(knownEntity)))) &&
            onEntitySelect(selectedEntityId, knownEntity)
        },
      })
    },
  }
}
