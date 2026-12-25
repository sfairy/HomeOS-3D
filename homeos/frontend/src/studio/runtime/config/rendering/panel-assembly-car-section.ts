/** 面板总装切片：小型车辆（汽车）设备状态 / 充电 / 胎压分区。 */

import {
  carChargingMappingError,
  carOpeningReading,
  carPresenceEntityAllowed,
  carPresenceReading,
  carState,
} from '../../devices/vehicle/vehicle'
import {
  carTireWheels as carTireWheelsFor,
  defaultCarTires,
  retargetCarTires,
  supportsCarTires,
} from '../../devices/vehicle/vehicle'
import { deviceEntityCatalog } from '../device-entity-config'
import { catalogEntityLabel } from './catalog-entity-label'
import { appendBackgroundOpacityControl } from '../../core/label-appearance'

/** 「车辆状态」分区：电量实体 + 「车辆充电」折叠块 + 在家/离家 + 开合 + 状态卡片 + 胎压。 */
export function appendCarStatusSection(context: {
  editorHost: any
  vector: any
  createConfigSection: (sectionTitle: any, sectionOptions?: { collapsible?: boolean; hideTitle?: boolean }) => any
  createConfigRow: (parentSectionElement: any) => any
  createSelectRow: (...args: any[]) => any
  createSettingRow: (rowContainer: any, rowLabel: any, rowControl: any) => any
  refreshEditorPreview: (markChanged?: boolean) => any
  renderPanel: () => unknown
  renderCarPresenceBlock: any
  renderVehicleStateMapping: any
  renderCarOpeningSection: any
  renderAirPurifierBindingSection: (sizeFieldContainer: any, sizeFieldTarget: any, sizeFieldOptions: any) => any
}): void {
  const {
    editorHost,
    vector,
    createConfigSection,
    createSelectRow,
    createSettingRow,
    refreshEditorPreview,
    renderPanel,
  } = context
  const carStatusSectionElement = createConfigSection('车辆状态'),
    carEntityCatalog = deviceEntityCatalog(
      editorHost.entities,
      vector.deviceId,
      editorHost.latestStates || editorHost.states,
    ),
    readCarEntityState = (entityId: string) => {
      const carStatesRef = editorHost.latestStates ? editorHost.latestStates : editorHost.states
      return carStatesRef?.get?.(entityId) ?? carStatesRef?.[entityId] ?? null
    },
    carStateSource = { get: readCarEntityState },
    vehicleStateRefreshers: Array<() => void> = [],
    openVehicleEntityPicker = ({
      trigger,
      title,
      entityId,
      onSelect,
    }: {
      trigger: HTMLElement
      title: string
      entityId?: string
      onSelect: (entityId: string, catalogEntity?: any) => void
    }) => {
      const pickerGeneration = ++editorHost.pickerGeneration
      editorHost.pickerHandle?.close()
      const handlePromise = editorHost.pickers?.entity?.({
        trigger,
        current: entityId || '',
        deviceKind: 'device-status',
        title,
        entityFilter: (entityProbe: any) => carPresenceEntityAllowed(entityProbe.entityId),
        onSelect(pickedEntityId: string, catalogEntity?: any) {
          if (
            editorHost.isDisposed ||
            !editorHost.isAccessAllowed ||
            pickerGeneration !== editorHost.pickerGeneration ||
            !trigger.isConnected ||
            !editorHost.getItemList().includes(vector)
          )
            return
          if (pickedEntityId === entityId) return
          if (pickedEntityId && !carPresenceEntityAllowed(pickedEntityId)) return
          if (catalogEntity?.entityId === pickedEntityId)
            editorHost.entities = [
              ...editorHost.entities.filter((catalogProbe: any) => catalogProbe.entityId !== pickedEntityId),
              catalogEntity,
            ]
          onSelect(pickedEntityId || '', catalogEntity)
          refreshEditorPreview()
          renderPanel()
        },
      })
      Promise.resolve(handlePromise)
        .then((pickerHandle: any) => {
          editorHost.isDisposed ||
          !editorHost.isAccessAllowed ||
          pickerGeneration !== editorHost.pickerGeneration ||
          !trigger.isConnected
            ? pickerHandle?.close()
            : (editorHost.pickerHandle = pickerHandle)
        })
        .catch((pickerError: any) => {
          !editorHost.isDisposed &&
            pickerGeneration === editorHost.pickerGeneration &&
            (editorHost.errorMessageElement.textContent = pickerError?.message || String(pickerError))
        })
    },
    // 「在家 / 离家」与「四门两舱」两段共用的依赖：同一个实体目录、同一份草稿对象。
    carCarMotionDeps = () => ({
      createElement: editorHost.createElement,
      createConfigSection,
      createConfigRow: context.createConfigRow,
      createSelectRow,
      createSettingRow,
      entityCatalog: carEntityCatalog,
      item: vector,
      openVehicleEntityPicker,
      readPresence: () => {
        const presenceReading = carPresenceReading(vector, carStateSource as any, '')
        return { ...presenceReading, matched: presenceReading.home }
      },
      readOpening: (part: string) => {
        const openingReading = carOpeningReading(vector.openings?.[part], carStateSource as any, '')
        return { ...openingReading, matched: openingReading.open }
      },
      isEditable: () => !editorHost.isDisposed && editorHost.isAccessAllowed,
      registerRefresh: (refresh: () => void) => {
        vehicleStateRefreshers.push(refresh)
      },
      previewCarOpening: (part: string, opening: boolean) =>
        (editorHost as any).previewCarOpening?.(String(vector.id || ''), part, opening),
      refreshEditorPreview,
      renderPanel,
    })
  // 「车辆状态」分区：电量实体是普通行；「车辆充电」是一条`details.i3d-vehicle-state[data-vehicle-state=charging]`，自带折叠标题与「· 已绑定」（`.i3d-vehicle-state-bound`）。
  const chargingDetailsElement = editorHost.createElement('details', 'i3d-vehicle-state')
  chargingDetailsElement.dataset.vehicleState = 'charging'
  chargingDetailsElement.open = !!vector.chargingEntityId
  chargingDetailsElement.append(editorHost.createElement('summary', '', '车辆充电（可选）') as HTMLElement)
  vector.chargingEntityId &&
    chargingDetailsElement
      .querySelector('summary')!
      .append(editorHost.createElement('span', 'i3d-vehicle-state-bound', ' · 已绑定'))
  const chargingBodyElement = editorHost.createElement('div', 'i3d-vehicle-state-body'),
    chargingSelectHostElement = editorHost.createElement('div', 'i3d-vehicle-state-fields')
  chargingBodyElement.append(chargingSelectHostElement)
  chargingDetailsElement.append(chargingBodyElement)
  for (const [carBindingField, carBindingLabel, carBindingDomains] of [
    ['batteryEntityId', '电量实体（%）', ['sensor']],
    ['chargingEntityId', '充电状态实体', ['binary_sensor', 'sensor']],
  ] as [string, string, string[]][]) {
    const carBindingOptions = carEntityCatalog
      .filter(
        (carEntityProbe) =>
          carBindingDomains.includes(carEntityProbe.entityId.split('.')[0]) &&
          carEntityProbe.enabled !== false &&
          !['missing', 'disabled'].includes(carEntityProbe.status),
      )
      .map((carEntityOptionEntry) => [
        carEntityOptionEntry.entityId,
        (carEntityOptionEntry.name || carEntityOptionEntry.entityId) + ' · ' + carEntityOptionEntry.entityId,
      ])
    vector[carBindingField] &&
      !carBindingOptions.some(([carOptionEntityId]) => carOptionEntityId === vector[carBindingField]) &&
      carBindingOptions.unshift([vector[carBindingField], vector[carBindingField] + '（失效或不属于当前设备）'])
    createSelectRow(
      // 充电状态实体落在 details 里，电量实体留在分区直属行（实测顺序）。
      carBindingField === 'chargingEntityId' ? chargingSelectHostElement : carStatusSectionElement,
      carBindingLabel,
      [['', '未绑定'], ...carBindingOptions],
      vector[carBindingField] || '',
      (pickedCarEntityId: any) => {
        ;(vector[carBindingField] = pickedCarEntityId),
          carBindingField === 'chargingEntityId' && delete vector.chargingStates,
          refreshEditorPreview(),
          renderPanel()
      },
    )
  }
  carStatusSectionElement.append(chargingDetailsElement)
  carStatusSectionElement.append(context.renderCarPresenceBlock(carCarMotionDeps()))
  // 实测：未绑定充电实体时 body 里**只有**实体选择一行，值输入与读数框都不出现。
  vector.chargingEntityId &&
    context.renderVehicleStateMapping(chargingBodyElement, carCarMotionDeps(), {
      mapping: vector.chargingStates,
      singleValue: true,
      groups: [
        ['active', '充电中', '充电状态值'],
        ['inactive', '不充电', '不充电状态值'],
      ],
      read: () => {
        const carStatusSnapshot = carState(vector, carStateSource as any)
        return {
          raw: carStatusSnapshot.chargingRaw,
          available: !!carStatusSnapshot.chargingRaw,
          matched: carStatusSnapshot.charging,
          automatic: !vector.chargingStates,
        }
      },
      validate: () => (vector.chargingStates ? carChargingMappingError(vector.chargingStates) : ''),
      changeMapping: (nextMapping: any) => {
        nextMapping ? (vector.chargingStates = nextMapping) : delete vector.chargingStates
      },
    })
  editorHost.refreshEffectSettings = () => {
    for (const refresh of [...vehicleStateRefreshers]) refresh()
  }
  editorHost.refreshEffectSettings()
  // 顺序：车辆状态（电量 / 充电 / 在家离家）→ 车辆开合 → 汽车状态卡片 → 四轮胎压。
  context.renderCarOpeningSection(carCarMotionDeps())
  editorHost.refreshEffectSettings()
  // 汽车状态卡片（顺序：车辆状态 → 汽车状态卡片 → 四轮胎压）。
  const carStatusCardSectionElement = createConfigSection('汽车状态卡片')
  context.renderAirPurifierBindingSection(carStatusCardSectionElement, vector, {
    width: 'cardWidth',
    font: 'cardFontSize',
    opacity: 'cardOpacity',
  })
  // 轮胎压：车型取景元数据里现成的 `type`，四轮车与电瓶车显示（轮位表不同）。
  const carModelEntry = editorHost.sceneMetadata?.floors
      ?.find((carFloorProbe: any) => carFloorProbe.id === vector.floorId)
      ?.cars?.find((carModelProbe: any) => carModelProbe.id === vector.modelId),
    carModelType = carModelEntry?.type,
    carSupportsTires = supportsCarTires(carModelType)
  if (!carSupportsTires) delete vector.tirePressure
  else {
    const tireSectionElement = createConfigSection(carModelType === 'scooter' ? '前后轮胎压' : '四轮胎压'),
      tireWheelCatalog = deviceEntityCatalog(
        editorHost.entities,
        vector.deviceId,
        editorHost.latestStates || editorHost.states,
      ).filter(
        (tireEntityProbe) =>
          tireEntityProbe.entityId.startsWith('sensor.') &&
          tireEntityProbe.enabled !== false &&
          !['missing', 'disabled'].includes(tireEntityProbe.status),
      ),
      tireWheelOptions = tireWheelCatalog.map((tireEntityOptionEntry) => [
        tireEntityOptionEntry.entityId,
        tireEntityOptionEntry.name || '未命名实体',
      ]),
      tireShowInput = editorHost.createElement('input')
    // 车型切换（四轮 ↔ 双轮）时先按新轮位表收口 —— 上游是整块替换`tirePressure`（开关随之关闭），所以这里的后续读写都要用收口后的对象。
    const retargetedTires = retargetCarTires(vector.tirePressure || defaultCarTires(), carModelType)
    vector.tirePressure = retargetedTires
    const tireConfig = retargetedTires
    tireShowInput.type = 'checkbox'
    tireShowInput.checked = tireConfig.enabled === true
    tireShowInput.addEventListener('change', () => {
      vector.tirePressure
        ? (vector.tirePressure.enabled = tireShowInput.checked)
        : (vector.tirePressure = {
            ...defaultCarTires(),
            enabled: tireShowInput.checked,
          }),
        refreshEditorPreview(),
        renderPanel()
    })
    createSettingRow(tireSectionElement, '显示胎压', tireShowInput)
    // 行顺序：显示胎压 → 轮位胎压实体 → 胎压显示方式 → 胎压字号（px） → 背景不透明度。
    for (const tireWheel of carTireWheelsFor(carModelType) ?? []) {
      const tireWheelValue = tireConfig.wheels[tireWheel.key] || '',
        tireWheelRowOptions = [...tireWheelOptions]
      // 失效实体插在「未绑定」之后（用 splice(1, 0, …)），不顶到列表首位。
      tireWheelValue &&
        !tireWheelRowOptions.some(([tireOptionEntityId]) => tireOptionEntityId === tireWheelValue) &&
        tireWheelRowOptions.splice(1, 0, [
          tireWheelValue,
          (catalogEntityLabel(editorHost, tireWheelValue) || '已绑定实体') + '（失效或不属于当前设备）',
        ])
      createSelectRow(
        tireSectionElement,
        tireWheel.label + '胎压实体',
        [['', '未绑定'], ...tireWheelRowOptions],
        tireWheelValue,
        (pickedTireEntityId: string) => {
          pickedTireEntityId
            ? (tireConfig.wheels[tireWheel.key] = pickedTireEntityId)
            : delete tireConfig.wheels[tireWheel.key]
          vector.tirePressure = tireConfig
          refreshEditorPreview()
        },
      )
    }
    createSelectRow(
      tireSectionElement,
      '胎压显示方式',
      [
        ['compact', '简洁数值'],
        ['named', '数值和轮位'],
      ],
      tireConfig.mode === 'named' ? 'named' : 'compact',
      (nextTireMode: string) => {
        tireConfig.mode = nextTireMode === 'named' ? 'named' : 'compact'
        refreshEditorPreview()
      },
    )
    // 字号对齐 `_0x4e6a59(...,!0x0)`：step=any、只校验 > 0、无上下限、输入即预览。
    const tireFontInput = editorHost.createElement('input'),
      applyTireFontSize = (nextTireFontSize: number) => {
        tireConfig.fontSize = nextTireFontSize
        refreshEditorPreview()
      }
    tireFontInput.type = 'number'
    tireFontInput.step = 'any'
    tireFontInput.value = String(Number.isFinite(tireConfig.fontSize) ? tireConfig.fontSize : 14)
    tireFontInput.addEventListener('input', () => {
      const tireFontDraft = tireFontInput.value.trim() === '' ? NaN : Number(tireFontInput.value)
      Number.isFinite(tireFontDraft) &&
        tireFontDraft > 0 &&
        tireFontDraft !== tireConfig.fontSize &&
        applyTireFontSize(tireFontDraft)
    })
    tireFontInput.addEventListener('change', () => {
      const tireFontDraft = tireFontInput.value.trim() === '' ? NaN : Number(tireFontInput.value)
      Number.isFinite(tireFontDraft) && tireFontDraft > 0
        ? ((tireFontInput.value = String(tireFontDraft)),
          tireFontDraft !== tireConfig.fontSize && applyTireFontSize(tireFontDraft))
        : (tireFontInput.value = String(tireConfig.fontSize))
    })
    createSettingRow(tireSectionElement, '胎压字号（px）', tireFontInput)
    appendBackgroundOpacityControl(tireSectionElement, tireConfig, 'opacity', refreshEditorPreview)
    tireSectionElement.append(
      editorHost.createElement(
        'p',
        'i3d-note',
        '轮位以车辆朝前时为准。单位沿用实体；未绑定轮位不显示，读数不可用时显示 —。字号和背景不透明度只影响胎压，电量卡片独立设置。',
      ),
    )
  }
  // 顺序已在上方落地（车辆状态 → 开合 → 胎压），这里不再追加。
}
