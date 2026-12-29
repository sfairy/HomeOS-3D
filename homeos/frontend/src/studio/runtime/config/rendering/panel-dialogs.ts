/** 配置编辑器「面板弹窗」：新增条目（`openAddDialog`，含可新增模型清单与种类切换）、吸尘器房间选择器（`openVacuumRoomPicker`）、幕布分组（`openCurtainGroupDialog`）。 */

import { CARD_TEXT_SIZE_PX } from '@/studio/bridge/presets'
import { DEFAULT_BUTTON_SIZE, buttonIconSize } from '@/studio/bridge/presets'
import { openConfigurationPicker } from '../configuration-picker'
import { bindPickerRow, openDeviceCategoryPicker } from './picker-row'
import { resolveDeviceCategoryProfile } from './device-category-choices'
import { configurationProgress } from '../configuration-progress'
import { createCurtainGroup, curtainGroupCandidates, curtainGroupEntryId } from '../../devices/cover/cover'
import {
  createLightCombination,
  incompatibleLight,
  lightEntries,
  MAX_COMBINATION_LIGHTS,
} from '@/studio/shared/light-combinations'
import { lightState } from '../../devices/light/light'
import { windowBindingHint } from '@/studio/shared/scene/window/models'
import { randomUUID } from '@/core/base/random-uuid'
import { withFixedLightEffects } from '@/studio/bridge/presets'
import { DEFAULT_LABEL_ICON_SIZE, DEFAULT_LABEL_SIZE } from '@/studio/bridge/temperature-humidity'
import { copyBatchFields, markerHeightBatchField, openBatchApply } from '../batch-apply'
import { nasGroups } from '../../devices/nas/nas'
import { requestInteraction3dAccess } from '@/studio/bridge/bridge'
import { filterClimateModels } from '../climate-kind'
import { wallPlanPoints } from '@/studio/shared/scene/arc'

/** 面板弹窗需要的外部句柄（**只读**，无 `let` 捕获、无重赋值）。`e` 是 `attachEditorPanelRendering(e)` 的入参；另 7 项是宿主里的兄弟函数，同时挂在宿主末尾`Object.assign(e, {...})` 的公开面上 —— 按 deps 注入与闭包捕获等价。 */
interface PanelDialogsDeps {
  /** 配置编辑器上下文对象（`editorHost.panelElement` / `editorHost.createElement` 等）。 */
  editorHost: any
  /** 关闭「新增」确认弹窗。 */
  closeAddDialog: () => any
  /** 下拉行（参数较多，按不透明回调注入）。 */
  createSelectRow: (...args: any[]) => any
  /** 局部重绘编辑器预览。 */
  refreshEditorPreview: (markChanged?: boolean) => any
  /** 整面板重绘。 */
  renderPanel: () => any
  /** 可新增的模型清单。 */
  listAddableModels: () => any[]
  /** 按设备种类切换编辑会话（参数较多，按不透明回调注入）。 */
  switchEditorKind: (...args: any[]) => any
  /** 行控件工厂（标签 + 控件 → 一行元素）。 */
  createSettingRow: (rowContainer: any, rowLabel: any, rowControl: any) => any
  /** 关闭「辅助弹窗」（宿主里那个 3 行小函数：`close` + `remove` + 置空）。**故意留在宿主**：它既被当函数调用、也被当回调直接传（`e.createButton("取消", closeAuxDialog)`），带参化会把点击事件当成 deps，所以按依赖注入而不是一起搬走。 */
  closeAuxDialog: () => any
  /** 编辑会话基线（**可变单元**）：字段清单 + 条目基线快照。必须是宿主那同一个对象引用（`switchEditorKind` 会重建整份、`renderVacuumShortcutPanel` 会清空）。 */
  editorSession: { fieldDefs: any[][]; baselineItemsById: Map<any, any> }
  /** 「保存中… / 已保存」状态元素（宿主建面板 chrome 时一次性创建，只读快照等价）。 */
  saveStatusElement: any
  /** 可编辑字段清单构造器（`switchEditorKind` 重建 `editorSession.fieldDefs` 时用）。 */
  buildEditableFieldList: () => any[][]
  /** 按设备种类把条目拍成「可持久化形状」。 */
  buildItemPayload: (item: any) => any
  /** 与基线比对，列出改动过的字段名。 */
  listChangedFields: (changedItem: any) => any[][]
}

/** 选择器里读到的条目 / 模型字段（配置编辑器内部形状）。 */
interface PickerChoiceRecord {
  id?: string
  label?: string
  icon?: string
  modelId?: string
  floorId?: string
  name?: string
  [key: string]: unknown
}

interface AddDialogProgressHost {
  sceneMetadata?: { floors?: ReadonlyArray<Record<string, unknown>> } | null
  floorSelection?: string
  collectionKey: string
  modelIdKey: string
  deviceKind?: string
  usesModelBinding?: boolean
  getItemList: () => ReadonlyArray<Record<string, unknown>>
}

/** 当前分类 / 当前楼层的配置进度。模型库取自场景元数据（按当前楼层收口），已配置取自编辑中的条目列表；灯组等场景项不需要选模型，只统计「已配置」。 */
function currentConfigurationProgress(editorHost: AddDialogProgressHost) {
  const floorRecords = editorHost.sceneMetadata?.floors ?? [],
    floorSelection = editorHost.floorSelection,
    scopedFloors =
      floorSelection && floorSelection !== 'all'
        ? floorRecords.filter((floorRecord) => floorRecord.id === floorSelection)
        : floorRecords,
    models = scopedFloors.flatMap((floorRecord) => {
      const modelList = editorHost.usesModelBinding ? floorRecord[editorHost.collectionKey] : floorRecord['groups']
      return filterClimateModels(
        Array.isArray(modelList) ? (modelList as Array<{ id?: unknown; type?: unknown }>) : [],
        String(editorHost.deviceKind || ''),
      )
    })
  return configurationProgress({
    models,
    bindings: editorHost.getItemList(),
    modelKey: (model) => model?.id as string | number | null | undefined,
    bindingKey: (binding) => binding[editorHost.modelIdKey] as string | number | null | undefined,
    requiresModel: Boolean(editorHost.usesModelBinding),
  })
}

/** 扫地机的「添加」弹窗（`ADD BUTTON` 分支）。 */
function openVacuumModelAddDialog(deps: PanelDialogsDeps, addDialogTriggerEvent: any = undefined) {
  const { editorHost, createSelectRow, refreshEditorPreview, renderPanel, listAddableModels } = deps
  const addableModels = listAddableModels() as ReadonlyArray<{ key: string; floor: { id: string }; group: any }>
  const kindLabel = String(editorHost.kindLabel || '扫地机')
  if (!addableModels.length) {
    editorHost.errorMessageElement.textContent = '当前楼层没有可添加的' + kindLabel + '模型。'
    return
  }
  void addDialogTriggerEvent
  const dialogElement = editorHost.createElement('dialog', 'settings-dialog i3d-add-dialog'),
    titleText = '添加' + kindLabel + '按钮'
  dialogElement.setAttribute('aria-label', titleText)
  const bodyElement = editorHost.createElement('div', 'i3d-add-dialog-body'),
    errorElement = editorHost.createElement('p', 'i3d-error')
  errorElement.setAttribute('role', 'status')
  // 关卡：标题行（kicker / h2 / ×），与 `configuration-picker` 的 dialog-heading 同构。
  const headingElement = editorHost.createElement('div', 'dialog-heading'),
    headingTextElement = editorHost.createElement('div')
  headingTextElement.append(
    editorHost.createElement('span', 'i3d-picker-kicker', 'ADD BUTTON'),
    editorHost.createElement('h2', '', titleText),
  )
  const closeButtonElement = editorHost.createButton('×', () => closeDialog())
  closeButtonElement.className = 'icon-button'
  closeButtonElement.setAttribute('aria-label', '关闭添加按钮窗口')
  headingElement.append(headingTextElement, closeButtonElement)

  const pickerRowHostElement = editorHost.createElement('div'),
    modelOptions: Array<[string, string]> = addableModels.map((addableModelEntry) => [
      addableModelEntry.key,
      editorHost.describeItem(addableModelEntry.group),
    ]),
    modelSelectElement = createSelectRow(
      pickerRowHostElement,
      '关联' + kindLabel + '模型',
      modelOptions,
      modelOptions[0]?.[0] || '',
      () => {},
    )
  void modelSelectElement
  let isAdding = false
  const performAdd = async () => {
    if (isAdding) return
    isAdding = true
    confirmButtonElement.disabled = true
    try {
      await requestInteraction3dAccess()
      if (editorHost.isDisposed || !editorHost.isAccessAllowed) throw new Error('该配置已变更，请重新选择。')
      const chosenOption = modelSelectElement.value,
        chosenModel = addableModels.find((addableModelEntry) => addableModelEntry.key === chosenOption)
      if (!chosenModel) throw new Error('该对象已添加或不再可用，请重新选择。')
      const newItem = {
        id: randomUUID(),
        floorId: chosenModel.floor.id,
        [editorHost.modelIdKey]: chosenModel.group.id,
        entityId: '',
        label: editorHost.describeItem(chosenModel.group),
        // 扫地机条目落在户型图上，默认放在模型自身坐标（同口径）。
        x: chosenModel.group.x,
        y: chosenModel.group.y,
        height: chosenModel.group.height ?? 0.2,
        icon: editorHost.defaultIcon,
        clickAction: 'focus',
      }
      editorHost.getItemList().push(newItem)
      editorHost.text = newItem.id
      closeDialog()
      renderPanel()
      refreshEditorPreview()
    } catch (addVacuumError: any) {
      errorElement.textContent = addVacuumError?.message || String(addVacuumError)
      confirmButtonElement.disabled = false
    } finally {
      isAdding = false
    }
  }
  const confirmButtonElement = editorHost.createButton('确定添加', () => void performAdd())
  confirmButtonElement.className = 'primary-action'
  confirmButtonElement.type = 'button'
  const cancelButtonElement = editorHost.createButton('取消', () => closeDialog())
  cancelButtonElement.type = 'button'
  const actionsElement = editorHost.createElement('div', 'dialog-actions')
  actionsElement.append(cancelButtonElement, confirmButtonElement)
  bodyElement.append(
    pickerRowHostElement,
    // 是**两段** `.i3d-note`（不是一段带换行）：`添加后可继续设置` 单独一行。
    editorHost.createElement('p', 'i3d-note', '添加后可继续设置'),
    editorHost.createElement('p', 'i3d-note', kindLabel + '按钮，最后点击“保存配置”完成保存。'),
    errorElement,
    actionsElement,
  )
  dialogElement.append(headingElement, bodyElement)
  let isClosed = false
  const closeDialog = () => {
    if (isClosed) return
    isClosed = true
    editorHost.addDialogState = null
    dialogElement.close()
    dialogElement.remove()
  }
  editorHost.addDialogState = dialogElement
  dialogElement.addEventListener('cancel', (cancelEvent: any) => {
    cancelEvent.preventDefault()
    closeDialog()
  })
  document.body.append(dialogElement)
  dialogElement.showModal()
  confirmButtonElement.focus()
}

/** 新增条目选择器（上游 `v475('add')`）：不再是自建 `i3d-add-dialog`，改用统一的 `openConfigurationPicker`；已配置的模型留在列表里但禁用，失败的文案写回弹窗而不是关窗。例外：**扫地机**仍走自建 `i3d-add-dialog`（`ADD BUTTON` 分支），因为它的模型要落到 `devices.vacuums` 且只问「关联哪台」，见 `openVacuumModelAddDialog`。 */
export function openAddDialog(deps: PanelDialogsDeps, addDialogTriggerEvent: any = undefined) {
  // 只解构本函数用到的子集（解构全集会被 no-unused-vars 判红）。
  const { editorHost, createSettingRow, refreshEditorPreview, renderPanel, listAddableModels, switchEditorKind } = deps
  if (
    editorHost.isDisposed ||
    !editorHost.isAccessAllowed ||
    editorHost.isCameraEditing ||
    editorHost.isCameraCommandPending ||
    editorHost.isRangeEditorOpen ||
    editorHost.addDialogState
  )
    return
  if (editorHost.isVacuumShortcutMode) {
    openVacuumRoomPicker(deps, addDialogTriggerEvent?.currentTarget || addDialogTriggerEvent?.target)
    return
  }
  // 扫地机模型：用独立的 `ADD BUTTON` 弹窗（只问「关联哪台」）。
  if (editorHost.isVacuumMode && editorHost.usesModelBinding) {
    openVacuumModelAddDialog(deps, addDialogTriggerEvent)
    return
  }
  const addableModels = listAddableModels() as ReadonlyArray<{ key: string }>,
    addableModelKeySet = new Set(addableModels.map((addableModelEntry) => addableModelEntry.key)),
    currentFloorRecord = (editorHost.sceneMetadata?.floors as ReadonlyArray<Record<string, unknown>> | undefined)?.find(
      (floorProbe) => floorProbe.id === editorHost.floorSelection,
    ),
    floorModelList = filterClimateModels(
      (currentFloorRecord
        ? (editorHost.usesModelBinding ? currentFloorRecord[editorHost.collectionKey] : currentFloorRecord.groups) || []
        : []) as ReadonlyArray<PickerChoiceRecord>,
      editorHost.deviceKind,
    ),
    pickerUnit = editorHost.usesModelBinding ? editorHost.kindLabel : '灯组',
    configuredModelKeySet = new Set(
      (editorHost.getItemList() as ReadonlyArray<PickerChoiceRecord>).map((configuredItemProbe) =>
        JSON.stringify([configuredItemProbe.floorId, configuredItemProbe[editorHost.modelIdKey as string]]),
      ),
    )
  // 「设备类型」不再放在新增弹窗里：浴霸是独立环境类别，在那一类里新增的条目固定写 `climateType: 'bath-heater'`；这里只处理空调模型。
  const pickerControlsElement = editorHost.createElement('div'),
    createPickerRow = bindPickerRow(editorHost, createSettingRow)
  editorHost.isDeviceKind &&
    createPickerRow({
      rowContainer: pickerControlsElement,
      rowLabel: '设备类别',
      currentLabel: resolveDeviceCategoryProfile(editorHost.deviceKind).label,
      onOpen: () =>
        openDeviceCategoryPicker(editorHost, {
          environmentCategory: false,
          onPicked: (pickedDeviceKind: string) => switchEditorKind(pickedDeviceKind, true),
        }),
    })
  const pickerChoices = floorModelList.map((floorModelEntry) => {
      const modelKey = JSON.stringify([currentFloorRecord?.id, floorModelEntry.id]),
        isConfigured = configuredModelKeySet.has(modelKey) || !addableModelKeySet.has(modelKey),
        // 开窗器与安防窗磁管同一扇窗：对面已经配过时必须提示，否则会重复绑一次。
        oppositeSideHint =
          editorHost.deviceKind === 'window-opener'
            ? windowBindingHint(
                floorModelEntry as { modelId?: string; legacyModels?: ReadonlyArray<{ modelId?: string }> },
                String(currentFloorRecord?.id || ''),
                'window-opener',
                editorHost.draftProperties,
              )
            : ''
      return {
        id: modelKey,
        label: editorHost.describeItem(floorModelEntry),
        icon: floorModelEntry.icon || editorHost.defaultIcon,
        wrapLabel: true,
        disabled: isConfigured,
        state: isConfigured ? ('configured' as const) : ('remaining' as const),
        detail: isConfigured ? '已配置' : '未配置 · 点击选择',
        hint: oppositeSideHint,
      }
    }),
    addGeneration = ++editorHost.pickerGeneration
  editorHost.pickerHandle?.close()
  let isAdding = false
  const pickerHandle = openConfigurationPicker({
    document: editorHost.editorDialogElement.ownerDocument,
    title: editorHost.isDeviceKind ? '添加设备' : '添加' + editorHost.kindLabel,
    kicker: 'MODEL SELECTION',
    // 上游这一处关闭按钮的 aria 是固定句「关闭添加按钮窗口」（不是「关闭添加设备」）。
    closeLabel: '关闭添加按钮窗口',
    unit: pickerUnit,
    description:
      (currentFloorRecord?.name ? '当前楼层：' + currentFloorRecord.name + '。' : '') +
      '已配置的对象不可重复添加；名称后显示户型备注。最后点击“保存配置”应用修改。',
    summary: currentConfigurationProgress(editorHost),
    controls: pickerControlsElement,
    emptyMessage: '本层没有' + pickerUnit + '，请先在 3D 户型图中添加。',
    // 卡片上写着「点击选择」，点下去就添加并关窗 —— 不再要求「选中 → 确定添加」两步。要连着加第二件就再点一次「添加」，面板会重算已配置列表。
    sections: [{ options: pickerChoices }],
    async onSelect(chosenModelKey: string) {
      if (
        isAdding ||
        editorHost.isDisposed ||
        !editorHost.isAccessAllowed ||
        editorHost.isCameraEditing ||
        editorHost.isCameraCommandPending ||
        editorHost.isRangeEditorOpen ||
        addGeneration !== editorHost.pickerGeneration
      )
        throw new Error('该配置已变更，请重新选择。')
      isAdding = true
      try {
        await requestInteraction3dAccess()
        if (editorHost.isDisposed || !editorHost.isAccessAllowed || addGeneration !== editorHost.pickerGeneration)
          throw new Error('该配置已变更，请重新选择。')
        const chosenModel = listAddableModels().find(
          (modelCandidateMatch: any) => modelCandidateMatch.key === chosenModelKey,
        )
        if (!chosenModel) throw new Error('该对象已添加或不再可用，请重新选择。')
        const newItem = {
          id: randomUUID(),
          floorId: chosenModel.floor.id,
          [editorHost.modelIdKey]: chosenModel.group.id,
          entityId: '',
          label: editorHost.describeItem(chosenModel.group),
          ...(editorHost.usesModelBinding
            ? {}
            : {
                x: chosenModel.group.x,
                y: chosenModel.group.y,
                height: chosenModel.group.height ?? chosenModel.floor.wallHeight ?? 2.8,
                fadeDuration: 0.3,
              }),
          ...(editorHost.isCoverMode
            ? {
                coverDirection: 'auto',
                curtainFabric: 'cloth',
                unboundPosition: 0,
              }
            : {}),
          size: DEFAULT_BUTTON_SIZE,
          iconSize: buttonIconSize(DEFAULT_BUTTON_SIZE),
          visible: true,
          icon:
            editorHost.deviceKind === 'fan' && chosenModel.group?.type === 'ceiling-fan'
              ? 'mdi:ceiling-fan'
              : editorHost.defaultIcon,
          clickAction: editorHost.usesStatusPanel ? 'focus-panel' : 'focus',
          ...(editorHost.deviceKind === 'climate' ? { climateType: 'air-conditioner' } : {}),
          ...(editorHost.deviceKind === 'bath-heater' ? { climateType: 'bath-heater' } : {}),
          ...(editorHost.deviceKind === 'fan' && chosenModel.group?.type === 'ceiling-fan'
            ? { visualMode: 'ceiling' }
            : editorHost.deviceKind === 'fan'
              ? { visualMode: 'tower' }
              : {}),
        }
        editorHost.usesModelBinding || Object.assign(newItem, withFixedLightEffects(newItem))
        editorHost.setItemList([...editorHost.getItemList(), newItem])
        editorHost.text = newItem.id
        refreshEditorPreview()
        renderPanel()
      } finally {
        isAdding = false
      }
    },
    onClose() {
      editorHost.pickerHandle === pickerHandle && (editorHost.pickerHandle = null)
    },
  })
  editorHost.isDisposed || !editorHost.isAccessAllowed || addGeneration !== editorHost.pickerGeneration
    ? pickerHandle.close()
    : (editorHost.pickerHandle = pickerHandle)
}

export async function openVacuumRoomPicker(deps: PanelDialogsDeps, roomPickerTriggerEvent: any) {
  // 只解构本函数用到的子集（解构全集会被 no-unused-vars 判红）。
  const { editorHost, refreshEditorPreview, renderPanel } = deps
  const vacuumModelRecord = editorHost.findVacuumModel()
  if (!vacuumModelRecord) {
    // 别再静默 return：宿主 `vacuumId` 与模型对不上时（例如切到「快捷指令」后没同步），之前的表现就是「点了添加快捷指令完全没反应」。
    editorHost.errorMessageElement.textContent = '未找到所属扫地机，请先回到「配置内容 - 设备与地图」添加并绑定扫地机。'
    return
  }
  const vacuumPickerGeneration = ++editorHost.pickerGeneration
  editorHost.pickerHandle?.close()
  try {
    const entity = await editorHost.pickers.entity({
      trigger: roomPickerTriggerEvent,
      deviceKind: 'vacuum-room',
      current: '',
      onSelect(pickedRoomEntityId: any) {
        if (
          editorHost.isDisposed ||
          !editorHost.isAccessAllowed ||
          vacuumPickerGeneration !== editorHost.pickerGeneration ||
          editorHost.findVacuumModel() !== vacuumModelRecord ||
          !pickedRoomEntityId
        )
          return
        const entityMetadataEntry = editorHost.entities.find(
            (entityMetadataProbe: any) => entityMetadataProbe.entityId === pickedRoomEntityId,
          ),
          entityStateRecord = editorHost.states?.get?.(pickedRoomEntityId),
          entityStateSnapshot = entityStateRecord?.newState || entityStateRecord,
          roomModelFloor = editorHost.sceneMetadata.floors.find(
            (roomFloorRecord: any) => roomFloorRecord.id === vacuumModelRecord.floorId,
          ),
          roomVacuumModel = roomModelFloor?.vacuums?.find(
            (roomVacuumModelProbe: any) => roomVacuumModelProbe.id === vacuumModelRecord.modelId,
          ),
          flatMap = (roomModelFloor?.plan?.walls || []).flatMap((wallSegment: any) => wallPlanPoints(wallSegment)),
          averageWallCoordinate = (axisKey: any) =>
            flatMap.length
              ? flatMap.reduce((coordinateSum: any, wallPoint: any) => coordinateSum + wallPoint[axisKey], 0) /
                flatMap.length
              : roomVacuumModel?.[axisKey] || 0,
          roomShortcutItem = {
            id: randomUUID(),
            entityId: pickedRoomEntityId,
            // 标签会画在场景上：只印名字，解析不到给通用文案，绝不回落实体 ID。
            label: entityMetadataEntry?.name || entityStateSnapshot?.attributes?.friendly_name || '房间快捷按钮',
            x: averageWallCoordinate('x'),
            y: averageWallCoordinate('y'),
            height: 0.08,
            size: DEFAULT_BUTTON_SIZE,
            iconSize: buttonIconSize(DEFAULT_BUTTON_SIZE),
            fontSize: CARD_TEXT_SIZE_PX,
            hitSize: DEFAULT_BUTTON_SIZE,
            icon: 'mdi:broom',
            visible: true,
          }
        editorHost.setItemList([...editorHost.getItemList(), roomShortcutItem])
        editorHost.text = roomShortcutItem.id
        editorHost.pickerGeneration++
        editorHost.pickerHandle?.close()
        editorHost.pickerHandle = null
        renderPanel()
        refreshEditorPreview()
      },
    })
    editorHost.isDisposed || vacuumPickerGeneration !== editorHost.pickerGeneration
      ? entity?.close()
      : (editorHost.pickerHandle = entity)
  } catch (roomPickerError: any) {
    editorHost.isDisposed || (editorHost.errorMessageElement.textContent = roomPickerError.message)
  }
}

export function openCurtainGroupDialog(deps: PanelDialogsDeps, onCancel: any) {
  // 只解构本函数用到的子集（解构全集会被 no-unused-vars 判红）。
  const { editorHost, closeAddDialog, createSelectRow, refreshEditorPreview, renderPanel, createSettingRow } = deps
  if (
    editorHost.isDisposed ||
    !editorHost.isAccessAllowed ||
    editorHost.isCameraEditing ||
    editorHost.isCameraCommandPending ||
    editorHost.addDialogState
  )
    return
  const candidateGroups: { id?: string; entityId?: string; label?: string }[] = curtainGroupCandidates(
    editorHost.draftProperties.environment,
    onCancel.id,
  )
  if (!candidateGroups.length) return
  const curtainGroupDialogElement = editorHost.createElement('dialog', 'settings-dialog i3d-add-dialog')
  editorHost.addDialogState = curtainGroupDialogElement
  curtainGroupDialogElement.setAttribute('aria-label', '组合窗帘')
  const curtainGroupDialogBodyElement = editorHost.createElement('div', 'i3d-add-dialog-body'),
    statusHeadingElement = editorHost.createElement('p', 'i3d-error')
  curtainGroupDialogBodyElement.append(
    editorHost.createElement('h2', '', '组合窗帘'),
    editorHost.createElement(
      'p',
      'i3d-note',
      '以“' +
        (onCancel.label || '当前窗帘') +
        '”为第一层，继承其入口位置、尺寸、点击行为和聚焦视角。点击同一位置的另一层窗帘完成组合。',
    ),
  )
  const statusBodyElement = createSelectRow(
      curtainGroupDialogBodyElement,
      '另一层窗帘',
      candidateGroups.map((curtainGroupOptionEntry) => [
        curtainGroupOptionEntry.id,
        // 只印名字：实体 ID（`cover.xxx`）对用户没有语义。
        curtainGroupOptionEntry.label || '未命名窗帘',
      ]),
      candidateGroups[0].id,
      () => {},
    ),
    statusEntityInputElement = editorHost.createElement('input')
  statusEntityInputElement.value = '双层窗帘'
  statusEntityInputElement.maxLength = 128
  createSettingRow(curtainGroupDialogBodyElement, '组合名称', statusEntityInputElement)
  curtainGroupDialogBodyElement.append(
    editorHost.createElement(
      'p',
      'i3d-note',
      '3D 画面只显示双图标，无文字；两个模型仍各自动画。不会移动模型或发送设备命令。',
    ),
  )
  const confirmStatusButton = editorHost.createButton('确定组合', () => {
    if (
      !(!editorHost.isAccessAllowed || editorHost.isDisposed || editorHost.addDialogState !== curtainGroupDialogElement)
    )
      try {
        const trimmedStatusValues = createCurtainGroup(
          editorHost.draftProperties.environment,
          onCancel.id,
          statusBodyElement.value,
          randomUUID(),
        )
        // 弹窗打开期间对方窗帘可能已被删除/改绑：`createCurtainGroup` 会抛错，但「找不到那扇窗帘」要单独给一句明确的文案（原文）。
        if (!trimmedStatusValues) throw new Error('该窗帘已变更，请重新选择。')
        trimmedStatusValues.label = statusEntityInputElement.value.trim() || '双层窗帘'
        editorHost.draftProperties.environment.curtainGroups = [
          ...editorHost.getCurtainGroupList(),
          trimmedStatusValues,
        ]
        editorHost.text = curtainGroupEntryId(trimmedStatusValues)
        closeAddDialog()
        refreshEditorPreview()
        renderPanel()
      } catch (trimmedStatusValue: any) {
        statusHeadingElement.textContent = trimmedStatusValue.message
      }
  })
  confirmStatusButton.className = 'primary'
  const statusActionsElement = editorHost.createElement('div', 'dialog-actions')
  statusActionsElement.append(editorHost.createButton('取消', closeAddDialog), confirmStatusButton)
  curtainGroupDialogBodyElement.append(statusHeadingElement, statusActionsElement)
  curtainGroupDialogElement.append(curtainGroupDialogBodyElement)
  document.body.append(curtainGroupDialogElement)
  curtainGroupDialogElement.addEventListener('cancel', (statusCancelEvent: any) => {
    statusCancelEvent.preventDefault(), closeAddDialog()
  })
  curtainGroupDialogElement.showModal()
}

/** 灯光不支持色温且为彩灯时不可加入组合（与舞台运行时同口径）。 */
export function editorLightIncompatible(editorHost: any, lightItem: any): boolean {
  const entityId = lightItem?.entityId
  if (!entityId?.startsWith('light.')) return false
  const stateStore = editorHost.latestStates || editorHost.states,
    entityState = stateStore?.get?.(entityId) ?? stateStore?.[entityId]
  if (entityState?.available === false || entityState?.newState?.available === false) return false
  const catalogEntry = (editorHost.entities || []).find((entity: any) => entity.entityId === entityId) || {
    entityId: entityId,
  }
  return incompatibleLight(lightState(entityId, entityState, catalogEntry))
}

/** 灯光组合候选：同层、未成组（或未属于当前组合）的单灯。 */
export function lightCombinationCandidates(
  properties: any,
  lightOrCombination: any,
  isIncompatible?: (light: any) => unknown,
): any[] {
  const lightList = properties?.lights || []
  return lightEntries(
    { lights: lightList, lightCombinations: properties?.lightCombinations || [] },
    isIncompatible,
  ).filter(
    (entry: any) =>
      entry.floorId === lightOrCombination.floorId && !entry.isLightCombination && entry.id !== lightOrCombination.id,
  )
}

const LIGHT_COMBINATION_INCOMPATIBLE_NOTE = '不支持色温的彩灯无法加入组合。'

/** 创建灯光组合 / 向已有组合追加成员（上游 `Ui`，支持跨页多选、搜索、上限 6 盏与不兼容彩灯拦截）。 */
export function openLightCombinationDialog(deps: PanelDialogsDeps, target: any, addToExisting = false) {
  const { editorHost, closeAddDialog, refreshEditorPreview, renderPanel } = deps
  if (
    editorHost.isDisposed ||
    !editorHost.isAccessAllowed ||
    editorHost.isCameraEditing ||
    editorHost.isCameraCommandPending ||
    editorHost.addDialogState
  )
    return
  if (editorHost.deviceKind !== 'light') return
  const draftProperties = editorHost.draftProperties
  const maxSelectable = MAX_COMBINATION_LIGHTS - (addToExisting ? target.memberIds.length : 1)
  const isIncompatibleLight = (lightItem: any) => editorLightIncompatible(editorHost, lightItem)
  const candidates = lightCombinationCandidates(draftProperties, target, isIncompatibleLight)
  if (!candidates.length || maxSelectable <= 0) return
  const lightList = draftProperties.lights || []
  const membersIncompatible = () =>
    addToExisting
      ? (target.memberIds || []).some((memberId: string) =>
          isIncompatibleLight(lightList.find((light: any) => light.id === memberId)),
        )
      : isIncompatibleLight(lightList.find((light: any) => light.id === target.id) || target)
  if (membersIncompatible()) {
    editorHost.configurationFeedback?.message?.(LIGHT_COMBINATION_INCOMPATIBLE_NOTE, 'error')
    return
  }
  const doc: Document = editorHost.editorDialogElement?.ownerDocument || document
  const dialog = doc.createElement('dialog') as HTMLDialogElement
  dialog.className = 'settings-dialog i3d-add-dialog i3d-light-chooser'
  editorHost.addDialogState = dialog
  const title = addToExisting ? '添加组合成员' : '创建灯光组合'
  dialog.setAttribute('aria-label', title)
  const heading = doc.createElement('div')
  heading.className = 'dialog-heading'
  const headingTitle = doc.createElement('h2')
  headingTitle.textContent = title
  heading.append(headingTitle)
  const body = doc.createElement('div')
  body.className = 'i3d-add-dialog-body i3d-light-selection'
  const tools = doc.createElement('div')
  tools.className = 'i3d-light-chooser-tools'
  const note = doc.createElement('p')
  note.className = 'i3d-note'
  const selectionContext = addToExisting
    ? `添加到“${target.label || '灯光组合'}”`
    : `选择与“${target.label || target.entityId || '灯光'}”组合的灯光`
  note.textContent = `最多可选 ${maxSelectable} 盏 · ${selectionContext}`
  const searchInput = doc.createElement('input')
  searchInput.type = 'search'
  searchInput.placeholder = '搜索灯光名称或实体 ID'
  searchInput.setAttribute('aria-label', searchInput.placeholder)
  tools.append(note, searchInput)
  const selectedIds = new Set<string>()
  const actions = doc.createElement('div')
  actions.className = 'dialog-actions'
  const checkedLabel = doc.createElement('span')
  checkedLabel.className = 'i3d-light-checked'
  checkedLabel.setAttribute('role', 'status')
  checkedLabel.textContent = '已选 0 盏'
  const cancelButton = doc.createElement('button')
  cancelButton.type = 'button'
  cancelButton.textContent = '取消'
  cancelButton.addEventListener('click', closeAddDialog)
  const confirmButton = doc.createElement('button')
  confirmButton.type = 'button'
  confirmButton.className = 'primary'
  confirmButton.textContent = addToExisting ? '添加' : '确认创建'
  confirmButton.disabled = true
  const rows: Array<{ row: HTMLElement; checkbox: HTMLInputElement; blocked: boolean; terms: string }> = []
  const emptyNote = doc.createElement('p')
  emptyNote.className = 'i3d-note'
  emptyNote.textContent = '没有匹配的灯光'
  emptyNote.hidden = true
  const syncSelectionState = () => {
    let reachedLimit = selectedIds.size >= maxSelectable
    for (const rowState of rows) {
      rowState.checkbox.disabled = rowState.blocked || (!rowState.checkbox.checked && reachedLimit)
    }
    confirmButton.disabled = !selectedIds.size
    checkedLabel.textContent = `已选 ${selectedIds.size} 盏`
  }
  for (const candidate of candidates) {
    const row = doc.createElement('label')
    const textWrap = doc.createElement('span')
    const name = doc.createElement('strong')
    name.textContent = candidate.label || '灯光'
    const entity = doc.createElement('small')
    const blocked = isIncompatibleLight(candidate)
    const entityText = candidate.entityId || '未绑定'
    entity.textContent = blocked ? `${entityText} · ${LIGHT_COMBINATION_INCOMPATIBLE_NOTE}` : entityText
    textWrap.append(name, entity)
    const checkbox = doc.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.disabled = blocked
    checkbox.addEventListener('change', () => {
      if (checkbox.checked && (blocked || selectedIds.size >= maxSelectable)) {
        checkbox.checked = false
        return
      }
      if (checkbox.checked) selectedIds.add(candidate.id)
      else selectedIds.delete(candidate.id)
      syncSelectionState()
    })
    row.append(checkbox, textWrap)
    body.append(row)
    rows.push({ row, checkbox, blocked, terms: `${name.textContent} ${entityText}`.toLowerCase() })
  }
  body.append(emptyNote)
  searchInput.addEventListener('input', () => {
    const keyword = searchInput.value.trim().toLowerCase()
    for (const { row, terms } of rows) row.hidden = !terms.includes(keyword)
    emptyNote.hidden = rows.some(({ row }) => !row.hidden)
    body.scrollTop = 0
  })
  confirmButton.addEventListener('click', () => {
    if (
      editorHost.isDisposed ||
      !editorHost.isAccessAllowed ||
      editorHost.addDialogState !== dialog ||
      editorHost.deviceKind !== 'light' ||
      !selectedIds.size ||
      selectedIds.size > maxSelectable
    )
      return
    const currentLightList = editorHost.draftProperties.lights || []
    const combos = editorHost.draftProperties.lightCombinations || []
    if (membersIncompatible()) {
      checkedLabel.textContent = LIGHT_COMBINATION_INCOMPATIBLE_NOTE
      return
    }
    const candidateIds = new Set(
      lightCombinationCandidates(editorHost.draftProperties, target, isIncompatibleLight).map((entry) => entry.id),
    )
    const selected = [...selectedIds].filter((id) => candidateIds.has(id))
    if (
      !selected.length ||
      selected.some((id) => isIncompatibleLight(currentLightList.find((light: any) => light.id === id)))
    ) {
      checkedLabel.textContent = LIGHT_COMBINATION_INCOMPATIBLE_NOTE
      return
    }
    if (addToExisting) {
      const current = combos.find((combination: any) => combination.id === target.id)
      if (!current || current.floorId !== target.floorId) {
        headingTitle.textContent = '该组合已变更，请重新选择。'
        confirmButton.disabled = true
        return
      }
      if (
        current.memberIds.length >= MAX_COMBINATION_LIGHTS ||
        current.memberIds.length + selected.length > MAX_COMBINATION_LIGHTS
      ) {
        checkedLabel.textContent = `每组最多 ${MAX_COMBINATION_LIGHTS} 盏灯`
        return
      }
      current.memberIds = [...new Set([...current.memberIds, ...selected])]
      editorHost.text = current.id
    } else {
      const sourceLight = currentLightList.find((light: any) => light.id === target.id)
      if (!sourceLight) {
        headingTitle.textContent = '该灯光已变更，请重新选择。'
        confirmButton.disabled = true
        return
      }
      const created = createLightCombination(sourceLight, selected, randomUUID())
      editorHost.draftProperties.lightCombinations = [...combos, created]
      editorHost.text = created.id
    }
    closeAddDialog()
    refreshEditorPreview()
    renderPanel()
  })
  actions.append(checkedLabel, cancelButton, confirmButton)
  dialog.append(heading, tools, body, actions)
  const closeOnCancel = (event: Event) => {
    event.preventDefault()
    closeAddDialog()
    refreshEditorPreview()
    renderPanel()
  }
  dialog.addEventListener('cancel', closeOnCancel)
  ;(editorHost.editorDialogElement?.parentElement || document.body).append(dialog)
  dialog.showModal()
}

export function openMetricsDialog(deps: PanelDialogsDeps, metricsTargetEntry: any) {
  // 只解构本函数用到的子集（解构全集会被 no-unused-vars 判红）。
  const { editorHost, closeAuxDialog, refreshEditorPreview, renderPanel } = deps
  const statusSource = metricsTargetEntry.statusSource
  if (
    !statusSource ||
    editorHost.isDisposed ||
    !editorHost.isAccessAllowed ||
    editorHost.isCameraEditing ||
    editorHost.isCameraCommandPending ||
    editorHost.auxDialogElement
  )
    return
  const set = new Set(
      statusSource.visibleMetrics || statusSource.metrics.map((metricEntry: any) => metricEntry.entityId),
    ),
    list: any = [],
    metricsDialogElement = editorHost.createElement('dialog', 'settings-dialog i3d-add-dialog i3d-nas-fields-dialog')
  editorHost.auxDialogElement = metricsDialogElement
  metricsDialogElement.setAttribute('aria-label', '选择 NAS 显示内容')
  const metricsHeadingElement = editorHost.createElement('div', 'dialog-heading'),
    metricsTitleElement = editorHost.createElement('h2', '', '选择显示内容'),
    metricsCloseButton = editorHost.createButton('×', closeAuxDialog)
  metricsCloseButton.className = 'icon-button'
  metricsCloseButton.setAttribute('aria-label', '关闭显示内容选择')
  metricsHeadingElement.append(metricsTitleElement, metricsCloseButton)
  const metricsBodyElement = editorHost.createElement('div', 'i3d-add-dialog-body'),
    metricsActionsElement = editorHost.createElement('div', 'dialog-actions'),
    selectionSummaryElement = editorHost.createElement('span', 'i3d-note'),
    syncMetricsSelection = () => {
      selectionSummaryElement.textContent = '已选 ' + set.size + ' 项'
      for (const metricVisibilityCheckboxElement of list)
        metricVisibilityCheckboxElement.checked = set.has(metricVisibilityCheckboxElement.value)
    }
  metricsActionsElement.append(
    editorHost.createButton('全选', () => {
      statusSource.metrics.forEach((selectableMetric: any) => set.add(selectableMetric.entityId))
      syncMetricsSelection()
    }),
    editorHost.createButton('全不选', () => {
      set.clear()
      syncMetricsSelection()
    }),
    selectionSummaryElement,
  )
  const nasFieldsContainerElement = editorHost.createElement('div', 'i3d-nas-fields'),
    filter = nasGroups(statusSource).filter(([nasGroupKey]) =>
      statusSource.metrics.some((nasGroupProbe: any) => nasGroupProbe.group === nasGroupKey),
    ),
    groupControlsByKey = new Map(),
    syncNasGroupOrder = () => {
      filter.forEach(([orderedGroupKey], groupIndex) => {
        const {
          section: mappedGroupSection,
          up: mappedUpButton,
          down: mappedDownButton,
        } = groupControlsByKey.get(orderedGroupKey)
        mappedUpButton.disabled = groupIndex === 0
        mappedDownButton.disabled = groupIndex === filter.length - 1
        nasFieldsContainerElement.append(mappedGroupSection)
      })
    }
  for (const [fieldGroupKey, fieldGroupLabel] of filter) {
    const groupMetrics = statusSource.metrics.filter((fieldGroupProbe: any) => fieldGroupProbe.group === fieldGroupKey),
      fieldGroupSectionElement = editorHost.createElement('section'),
      fieldGroupHeadingElement = editorHost.createElement('div', 'i3d-nas-fields-heading'),
      moveFieldGroup = (groupOffset: any) => {
        const index = filter.findIndex(([candidateGroupKey]) => candidateGroupKey === fieldGroupKey),
          groupTargetIndex = index + groupOffset
        groupTargetIndex < 0 ||
          groupTargetIndex >= filter.length ||
          (([filter[index], filter[groupTargetIndex]] = [filter[groupTargetIndex], filter[index]]), syncNasGroupOrder())
      },
      groupUpButtonElement = editorHost.createButton('↑', () => moveFieldGroup(-1)),
      groupDownButtonElement = editorHost.createButton('↓', () => moveFieldGroup(1))
    groupUpButtonElement.setAttribute('aria-label', '上移' + fieldGroupLabel + '分组')
    groupDownButtonElement.setAttribute('aria-label', '下移' + fieldGroupLabel + '分组')
    groupUpButtonElement.title = '上移分组'
    groupDownButtonElement.title = '下移分组'
    fieldGroupHeadingElement.append(
      editorHost.createElement('h4', '', fieldGroupLabel),
      groupUpButtonElement,
      groupDownButtonElement,
    )
    fieldGroupSectionElement.append(fieldGroupHeadingElement)
    groupControlsByKey.set(fieldGroupKey, {
      section: fieldGroupSectionElement,
      up: groupUpButtonElement,
      down: groupDownButtonElement,
      metrics: groupMetrics,
    })
    const metricControlsByEntityId = new Map(),
      syncNasMetricOrder = () =>
        groupMetrics.forEach((metricItem: any, metricIndex: any) => {
          const metricControl = metricControlsByEntityId.get(metricItem.entityId)
          metricControl.up.disabled = metricIndex === 0
          metricControl.down.disabled = metricIndex === groupMetrics.length - 1
          fieldGroupSectionElement.append(metricControl.row)
        })
    for (const nasMetric of groupMetrics) {
      const metricRowElement = editorHost.createElement('div', 'i3d-nas-fields-row'),
        metricLabelElement = editorHost.createElement('label'),
        metricCheckboxElement = editorHost.createElement('input')
      metricCheckboxElement.type = 'checkbox'
      metricCheckboxElement.value = nasMetric.entityId
      metricCheckboxElement.setAttribute('aria-label', nasMetric.label)
      metricLabelElement.title = nasMetric.entityId
      metricCheckboxElement.addEventListener('change', () => {
        metricCheckboxElement.checked ? set.add(metricCheckboxElement.value) : set.delete(metricCheckboxElement.value),
          syncMetricsSelection()
      })
      const moveNasMetric = (metricOffset: any) => {
          const indexOf = groupMetrics.indexOf(nasMetric),
            metricTargetIndex = indexOf + metricOffset
          metricTargetIndex < 0 ||
            metricTargetIndex >= groupMetrics.length ||
            (([groupMetrics[indexOf], groupMetrics[metricTargetIndex]] = [
              groupMetrics[metricTargetIndex],
              groupMetrics[indexOf],
            ]),
            syncNasMetricOrder())
        },
        metricUpButtonElement = editorHost.createButton('↑', () => moveNasMetric(-1)),
        metricDownButtonElement = editorHost.createButton('↓', () => moveNasMetric(1))
      metricUpButtonElement.setAttribute('aria-label', '上移' + nasMetric.label)
      metricDownButtonElement.setAttribute('aria-label', '下移' + nasMetric.label)
      metricUpButtonElement.title = '上移内容'
      metricDownButtonElement.title = '下移内容'
      metricControlsByEntityId.set(nasMetric.entityId, {
        row: metricRowElement,
        up: metricUpButtonElement,
        down: metricDownButtonElement,
      })
      list.push(metricCheckboxElement)
      metricLabelElement.append(metricCheckboxElement, editorHost.createElement('span', '', nasMetric.label))
      metricRowElement.append(metricLabelElement, metricUpButtonElement, metricDownButtonElement)
      fieldGroupSectionElement.append(metricRowElement)
    }
    syncNasMetricOrder()
    nasFieldsContainerElement.append(fieldGroupSectionElement)
  }
  syncNasGroupOrder()
  const metricsDialogActionsElement = editorHost.createElement('div', 'dialog-actions'),
    confirmMetricsButton = editorHost.createButton('确定', () => {
      if (
        editorHost.isDisposed ||
        !editorHost.isAccessAllowed ||
        metricsTargetEntry.statusSource !== statusSource ||
        !editorHost.getItemList().includes(metricsTargetEntry)
      )
        return closeAuxDialog()
      statusSource.metrics = filter.flatMap(([flatGroupKey]) => groupControlsByKey.get(flatGroupKey).metrics)
      statusSource.visibleMetrics = statusSource.metrics
        .filter((metricVisibleProbe: any) => set.has(metricVisibleProbe.entityId))
        .map((metricVisibleEntry: any) => metricVisibleEntry.entityId)
      statusSource.groupOrder = filter.map(([mapGroupKey]) => mapGroupKey)
      closeAuxDialog()
      refreshEditorPreview()
      renderPanel()
      editorHost.configurationFeedback?.changed()
    })
  confirmMetricsButton.className = 'primary'
  metricsDialogActionsElement.append(editorHost.createButton('取消', closeAuxDialog), confirmMetricsButton)
  metricsBodyElement.append(
    metricsActionsElement,
    nasFieldsContainerElement,
    editorHost.createElement('p', 'i3d-note', '用 ↑ ↓ 调整分组和组内内容顺序；确定后点击“保存配置”保存。'),
    metricsDialogActionsElement,
  )
  metricsDialogElement.append(metricsHeadingElement, metricsBodyElement)
  document.body.append(metricsDialogElement)
  syncMetricsSelection()
  metricsDialogElement.addEventListener('cancel', (metricsCancelEvent: any) => {
    metricsCancelEvent.preventDefault(), closeAuxDialog()
  })
  metricsDialogElement.showModal()
}

export function openCurtainGroupBatchApplyDialog(deps: PanelDialogsDeps, sourceGroup: any, linkedFieldProbe = false) {
  // 只解构本函数用到的子集（解构全集会被 no-unused-vars 判红）。
  const {
    editorHost,
    editorSession,
    refreshEditorPreview,
    renderPanel,
    buildEditableFieldList,
    buildItemPayload,
    listChangedFields,
  } = deps
  if (
    editorHost.isDisposed ||
    !editorHost.isAccessAllowed ||
    editorHost.isCameraEditing ||
    editorHost.isCameraCommandPending ||
    editorHost.isRangeEditorOpen ||
    editorHost.auxDialogElement
  )
    return
  const displayFieldValue = linkedFieldProbe
      ? [
          ['size', '按钮大小', 'px'],
          // 组合窗帘的批量字段与上游 `_0xfe895a(…, true)` 一致：大小 / 图标大小 / 触控范围 / 按钮显示。
          ['iconSize', '图标大小', 'px'],
          ['hitSize', '触控范围', 'px'],
          ['buttonVisibility', '按钮显示', ''],
        ]
      : buildEditableFieldList(),
    options = {
      ...sourceGroup,
      ...buildItemPayload(sourceGroup),
    }
  !editorHost.usesModelBinding &&
    !linkedFieldProbe &&
    (displayFieldValue.push(['icon', '图标', ''], ['buttonVisibility', '按钮显示', '']),
    (options.icon = sourceGroup.icon || editorHost.defaultIcon),
    (options.buttonVisibility = sourceGroup.buttonHidden
      ? '隐藏（不可点击）'
      : sourceGroup.hiddenClickable
        ? '隐藏（可点击）'
        : '显示'))
  const itemFloorId = editorHost.sceneMetadata?.floors
    .find((floorOtherItems: any) => floorOtherItems.id === sourceGroup.floorId)
    ?.[editorHost.collectionKey]?.find((targetFloorRecord: any) => targetFloorRecord.id === sourceGroup.modelId)
  if (
    ((options.height =
      sourceGroup.height ??
      (editorHost.isVacuumShortcutMode
        ? 0.08
        : editorHost.isVacuumMode
          ? (Number(itemFloorId?.elevation) || 0) + (Number(itemFloorId?.height) || 0.85) + 0.25
          : itemFloorId?.height)),
    displayFieldValue.push(['height', '高度', ' 米']),
    !editorHost.isVacuumShortcutMode &&
      editorHost.deviceKind !== 'smallcar' &&
      displayFieldValue.push(['clickAction', '点击行为', '']),
    editorHost.isCoverMode &&
      !linkedFieldProbe &&
      displayFieldValue.push(
        ['iconStateReversed', '图标状态反向', ''],
        ['curtainFabric', '帘布类型', ''],
        ['coverKind', '窗帘类型', ''],
        ['coverDirection', '开合方向', ''],
        ['unboundPosition', '未绑定时展示状态', '%'],
      ),
    editorHost.isVacuumMode &&
      ((options.motionEnabled = sourceGroup.motionEnabled !== false),
      (options.funMessages = sourceGroup.funMessages !== false),
      displayFieldValue.push(['motionEnabled', '跟随真实位置移动', ''], ['funMessages', '工作时趣味短句', ''])),
    linkedFieldProbe)
  ) {
    const floorOptionsElement = editorHost
        .getItemList()
        .find((floorTargetItem: any) => floorTargetItem.id === sourceGroup.memberIds?.[0]),
      checkedTargetCount = editorHost.sceneMetadata?.floors
        .find((checkedFieldProbe: any) => checkedFieldProbe.id === sourceGroup.floorId)
        ?.curtains?.find((checkedFieldCheckbox: any) => checkedFieldCheckbox.id === floorOptionsElement?.modelId)
    options.height = sourceGroup.height ?? floorOptionsElement?.height ?? checkedTargetCount?.height
    options.clickAction = sourceGroup.clickAction || 'focus'
    options.panelLayout = sourceGroup.panelLayout || 'horizontal'
    displayFieldValue.push(['panelLayout', '弹窗布局', ''])
  }
  editorHost.isCoverMode &&
    !linkedFieldProbe &&
    ((options.curtainFabric = sourceGroup.curtainFabricOverride
      ? sourceGroup.curtainFabric
      : itemFloorId?.curtainFabric || sourceGroup.curtainFabric || 'cloth'),
    (options.coverKind = sourceGroup.coverKindOverride
      ? sourceGroup.coverKind
      : itemFloorId?.curtainForm === 'roller'
        ? 'roller'
        : sourceGroup.coverKind || 'standard'),
    (options.iconStateReversed = sourceGroup.iconStateReversed === true))
  const changedFieldNameSet = new Set([
      'height',
      'clickAction',
      'coverKind',
      'coverDirection',
      'unboundPosition',
      'motionEnabled',
      'panelLayout',
    ]),
    updatedTargetItems = displayFieldValue.map(([memberFieldKey, memberFieldLabel, memberFieldUnit]) => ({
      key: memberFieldKey,
      label: memberFieldLabel,
      unit: memberFieldUnit,
      optional: changedFieldNameSet.has(memberFieldKey),
      ...(['cardOpacity', 'backgroundOpacity'].includes(memberFieldKey)
        ? {
            format: (formattedPercentValue: any) => Math.round(formattedPercentValue * 100),
          }
        : {}),
      ...(memberFieldKey === 'height'
        ? {
            format: (formattedSizeLabel: any) =>
              Number.isFinite(formattedSizeLabel) ? formattedSizeLabel.toFixed(1) : '跟随各自模型',
          }
        : {}),
      ...(memberFieldKey === 'buttonVisibility'
        ? {
            write: (optionHint: any, optionCheckboxList: any) => {
              optionHint.buttonHidden = optionCheckboxList === '隐藏（不可点击）'
              optionHint.hiddenClickable = optionCheckboxList === '隐藏（可点击）'
            },
          }
        : {}),
      ...(memberFieldKey === 'curtainFabric'
        ? {
            write: (writeFieldKey: any, writeFieldValue: any) => {
              writeFieldKey.curtainFabric = writeFieldValue
              writeFieldKey.curtainFabricOverride = true
            },
          }
        : {}),
      ...(memberFieldKey === 'coverKind'
        ? {
            write: (groupFieldLabel: any, groupFieldUnit: any) => {
              groupFieldLabel.coverKind = groupFieldUnit
              groupFieldLabel.coverKindOverride = true
            },
          }
        : {}),
      ...(memberFieldKey === 'unboundPosition'
        ? {
            compatible: (otherCurtainGroup: any) => !otherCurtainGroup.entityId,
          }
        : {}),
    })),
    selectedFieldKeys = (
      linkedFieldProbe ? editorHost.draftProperties.environment.curtainGroups : editorHost.getItemList()
    ).filter(
      (batchCancelEvent: any) =>
        batchCancelEvent.id !== sourceGroup.id &&
        (editorHost.isVacuumShortcutMode || batchCancelEvent.floorId === sourceGroup.floorId),
    )
  editorHost.auxDialogElement = openBatchApply({
    title: linkedFieldProbe ? '应用组合窗帘设置' : '应用' + editorHost.kindLabel + '设置',
    source: options,
    targets: selectedFieldKeys,
    fields: updatedTargetItems,
    changed: linkedFieldProbe
      ? []
      : [
          ...new Set([
            ...listChangedFields(sourceGroup).map(([changedFieldKey]) => changedFieldKey),
            ...updatedTargetItems
              .filter(
                (sourceItem) =>
                  sourceGroup[sourceItem.key] !==
                  (editorSession.baselineItemsById.get(sourceGroup.id) as any)?.[sourceItem.key],
              )
              .map((candidateEntry) => candidateEntry.key),
          ]),
        ],
    onClose: () => {
      editorHost.auxDialogElement = null
    },
    onApply: async (nextMemberId: any, createGroupError: any) => {
      if (
        (await requestInteraction3dAccess(),
        editorHost.isDisposed || !editorHost.isAccessAllowed || !editorHost.auxDialogElement?.open)
      )
        throw new Error('配置已关闭或授权不可用')
      for (const batchTargetItem of nextMemberId) copyBatchFields(batchTargetItem, options, createGroupError)
      refreshEditorPreview()
      renderPanel()
      // 上游在批量应用后写的是「已应用到 N 个目标，待保存配置」（不是通用的「有未保存的修改」）。
      const appliedStatusText = '已应用到 ' + nextMemberId.length + ' 个目标，待保存配置'
      editorHost.configurationFeedback?.applied
        ? editorHost.configurationFeedback.applied(appliedStatusText)
        : editorHost.configurationFeedback?.changed()
    },
  })
}

export function openLabelBatchApplyDialog(deps: PanelDialogsDeps, sourceLabelItem: any) {
  // 只解构本函数用到的子集（解构全集会被 no-unused-vars 判红）。
  const { editorHost, refreshEditorPreview, renderPanel } = deps
  editorHost.isDisposed ||
    !editorHost.isAccessAllowed ||
    editorHost.auxDialogElement ||
    (editorHost.auxDialogElement = openBatchApply({
      title: '应用环境标签设置',
      source: sourceLabelItem,
      targets: editorHost
        .getItemList()
        .filter(
          (labelTargetProbe: any) =>
            labelTargetProbe.id !== sourceLabelItem.id && labelTargetProbe.floorId === sourceLabelItem.floorId,
        ),
      fields: [
        markerHeightBatchField(false),
        {
          key: 'size',
          label: '信息框宽度',
          unit: ' px',
          fallback: DEFAULT_LABEL_SIZE,
        },
        {
          key: 'iconSize',
          label: '文字大小',
          unit: ' px',
          fallback: DEFAULT_LABEL_ICON_SIZE,
        },
        {
          key: 'opacity',
          label: '背景不透明度',
          unit: '%',
          fallback: 1,
          format: (opacityPercentValue: any) => Math.round(opacityPercentValue * 100),
        },
        {
          key: 'columns',
          label: '排列方式',
          fallback: 0,
          format: (columnCountText: any) => (columnCountText ? '每行 ' + columnCountText + ' 项' : '自动'),
        },
        {
          key: 'showMetricNames',
          label: '显示指标名称',
          fallback: true,
          format: (resetGroupFocusError: any) => (resetGroupFocusError ? '显示' : '隐藏'),
        },
      ],
      onClose: () => {
        editorHost.auxDialogElement = null
      },
      onApply: (appliedTargets: any, appliedValues: any) => {
        if (editorHost.isDisposed || !editorHost.isAccessAllowed) throw new Error('配置不可用')
        for (const _args of appliedTargets) copyBatchFields(_args, sourceLabelItem, appliedValues)
        refreshEditorPreview()
        renderPanel()
        // 环境标签的批量应用文案单独一份（上游 `已应用到 N 个环境标签，待保存配置`）。
        const appliedStatusText = '已应用到 ' + appliedTargets.length + ' 个环境标签，待保存配置'
        editorHost.configurationFeedback?.applied
          ? editorHost.configurationFeedback.applied(appliedStatusText)
          : editorHost.configurationFeedback?.changed()
      },
    }))
}
