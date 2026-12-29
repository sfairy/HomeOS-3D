/** 配置编辑器「面板分区」渲染器集合 */

import { DEFAULT_BUTTON_SIZE, buttonIconSize } from '@/studio/bridge/presets'
import { catalogEntityLabel } from './catalog-entity-label'
import {
  defaultDeviceStatusRule,
  deviceIndicatorChoices,
  deviceStatusChoices,
  NUMERIC_OPERATORS,
} from '../../devices/device/device'
import { indicatorConditionFields, indicatorEntitySupport } from './indicator-condition-editor'
import { normalizeInteraction3dLightingMode } from '@/studio/bridge/definition'
import { appendConfigListSummary } from '../config-list-summary'
import { withInteractionLightEffects } from '@/studio/bridge/presets'
import {
  normalizeTemperatureHumidity,
  DEFAULT_LABEL_ICON_SIZE,
  DEFAULT_LABEL_SIZE,
  ENVIRONMENT_BATTERY,
  ENVIRONMENT_METRICS,
  MAX_LABEL_ICON_SIZE,
  MAX_LABEL_SIZE,
  MIN_LABEL_ICON_SIZE,
  MIN_LABEL_SIZE,
  temperatureHumidityFloorCenter,
} from '@/studio/bridge/temperature-humidity'
import { appendBackgroundOpacityControl } from '../../core/label-appearance'
import { curtainGroupEntryId } from '../../devices/cover/cover'
import { lightEntries, MAX_COMBINATION_LIGHTS, ungroupLight } from '@/studio/shared/light-combinations'
import { randomUUID } from '@/core/base/random-uuid'
import { bindPickerRow } from './picker-row'
import { editorLightIncompatible } from './panel-dialogs'
import { normalizeHeatingBoilerBindings } from './boiler-section'
import { openConfigurationPicker } from '../configuration-picker'
import { markerHeightControls } from '@/studio/runtime/core/marker-input'

/** 面板分区渲染需要的外部句柄（**只读**：`e` 只被读属性 / 写它自己的字段，不重新绑定）。`e` 是 `attachEditorPanelRendering(e)` 的入参（配置编辑器上下文对象）；另 4 项是宿主里的兄弟函数，同时挂在宿主末尾 `Object.assign(e, {...})` 的公开面上，所以按 deps 注入与闭包捕获等价。 */
interface PanelSectionsDeps {
  /** 配置编辑器上下文对象（`editorHost.panelElement` / `editorHost.draftProperties` / `editorHost.createElement` 等）。 */
  editorHost: any
  /** 关闭「新增」确认弹窗。 */
  closeAddDialog: () => any
  /** 局部重绘编辑器预览。 */
  refreshEditorPreview: (markChanged?: boolean) => any
  /** 行控件工厂（标签 + 控件 → 一行元素）。 */
  createSettingRow: (rowContainer: any, rowLabel: any, rowControl: any) => any
  /** 整面板重绘。 */
  renderPanel: () => any
  /** 建一个分区容器（标题 + section）；`collapsible: false` 表示常驻展开（配置范围等）。 */
  createConfigSection: (sectionTitle: any, sectionOptions?: { collapsible?: boolean; hideTitle?: boolean }) => any
  /** 建一个配置行容器。 */
  createConfigRow: (parentSectionElement: any) => any
  /** 下拉行（参数较多，按不透明回调注入）。 */
  createSelectRow: (...args: any[]) => any
  /** 数字输入行（参数较多，按不透明回调注入）。 */
  createNumberRow: (...args: any[]) => any
  /** 尺寸行（宽 / 高 / 点击范围 / 缓动时长）。 */
  createSizeRow: (sizeRowContainer: any, sizeRowLabel: any, readSizeValue: any, onSizeValueChange: any) => any
  /** 图标尺寸联动。 */
  syncLinkedIconSize: (targetConfig: any, nextButtonSize: any) => any
  /** 「一键应用到其他」批量对话框（灯光 / 幕布分组共用）。 */
  openCurtainGroupBatchApplyDialog: (sourceGroup: any, linkedFieldProbe?: boolean) => any
  openLightCombinationDialog?: (target: any, addToExisting?: boolean) => any
  /** 「一键应用到其他」的标签位批量对话框。 */
  openLabelBatchApplyDialog: (sourceSection: any) => any
  /** 按设备种类切换编辑会话。 */
  switchEditorKind: (...args: any[]) => any
  /** 新增条目弹窗。 */
  openAddDialog: (addDialogTriggerEvent?: any) => any
  /** 编辑会话基线（**可变单元**）：吸尘器快捷面板会 `clear()` 条目基线，快照解构不等价。 */
  editorSession: { fieldDefs: any[][]; baselineItemsById: Map<any, any> }
  /** 「一键应用」按钮重建器的**可变单元**（宿主 `let refreshBatchButtons`）：面板总装与吸尘器快捷面板都会**重新赋值**它，所以按单元注入而不是按值。 */
  refreshBatchButtonsCell: { current: () => any }
}

export function ensureItemCollections(deps: PanelSectionsDeps) {
  const { editorHost } = deps
  // 壁挂炉的绑定是每层一条标准家电控件记录（完整 APPLIANCE_FIELDS 形状），不走通用卡片集合规整：这里只做存量记录迁移与字段补齐。
  if (editorHost.deviceKind === 'heating-boiler') {
    normalizeHeatingBoilerBindings(editorHost)
    return
  }
  if (
    (editorHost.usesStatusPanel &&
      (editorHost.draftProperties.devices = {
        ...editorHost.draftProperties.devices,
        [editorHost.collectionKey]: editorHost.draftProperties.devices?.[editorHost.collectionKey] || [],
      }),
    editorHost.isTemperatureHumidityMode)
  ) {
    editorHost.draftProperties.environment = {
      ...editorHost.draftProperties.environment,
      temperatureHumidity: (editorHost.draftProperties.environment?.temperatureHumidity || []).map(
        normalizeTemperatureHumidity,
      ),
    }
    return
  }
  if (
    (editorHost.usesModelBinding &&
      !editorHost.usesStatusPanel &&
      (editorHost.draftProperties.environment = {
        ...editorHost.draftProperties.environment,
        dimStrength: Number.isFinite(editorHost.draftProperties.environment?.dimStrength)
          ? Math.max(0, Math.min(100, editorHost.draftProperties.environment.dimStrength))
          : 70,
        [editorHost.collectionKey]: editorHost.draftProperties.environment?.[editorHost.collectionKey] || [],
        ...(editorHost.isCoverMode
          ? {
              curtainGroups: (editorHost.draftProperties.environment?.curtainGroups || []).map(
                (curtainGroupItem: any) => ({
                  ...curtainGroupItem,

                  iconSize: buttonIconSize(curtainGroupItem.size),
                }),
              ),
            }
          : {}),
      }),
    editorHost.isVacuumShortcutMode)
  ) {
    for (const vacuumModelItem of editorHost.draftProperties.devices.vacuums)
      vacuumModelItem.shortcuts = (vacuumModelItem.shortcuts || []).map((vacuumShortcutItem: any) =>
        vacuumShortcutItem.visible === false
          ? {
              ...vacuumShortcutItem,
              visible: true,
              buttonHidden: true,
              hiddenClickable: false,
            }
          : vacuumShortcutItem,
      )
  }
  editorHost.vacuumId ||= editorHost.draftProperties.devices?.vacuums?.[0]?.id || ''
  editorHost.isVacuumMode && (editorHost.text = editorHost.vacuumId)
  editorHost.setItemList(
    (editorHost.getItemList() || [])
      .filter(
        (visibleItemProbe: any) =>
          editorHost.isVacuumShortcutMode || editorHost.isCoverMode || visibleItemProbe.visible !== false,
      )
      .map((normalizedItem: any) => {
        const size =
          Number.isFinite(normalizedItem.size) && normalizedItem.size > 0 ? normalizedItem.size : DEFAULT_BUTTON_SIZE
        return {
          ...(editorHost.usesModelBinding || editorHost.isTemperatureHumidityMode
            ? normalizedItem
            : withInteractionLightEffects(
                normalizedItem,
                normalizeInteraction3dLightingMode(
                  editorHost.draftProperties.lightingMode,
                  editorHost.draftProperties.lightingModeVersion,
                ),
              )),
          size: size,
          visible: editorHost.isVacuumShortcutMode || editorHost.isCoverMode ? normalizedItem.visible !== false : true,
          icon: normalizedItem.icon || editorHost.defaultIcon,
          ...(editorHost.usesModelBinding || editorHost.isTemperatureHumidityMode
            ? {}
            : {
                fadeDuration: normalizedItem.fadeDuration ?? 0.3,
              }),
          ...(editorHost.isCoverMode
            ? {
                coverKind: ['standard', 'dream', 'roller'].includes(normalizedItem.coverKind)
                  ? normalizedItem.coverKind
                  : 'standard',
                coverDirection: ['left', 'right', 'split'].includes(normalizedItem.coverDirection)
                  ? normalizedItem.coverDirection
                  : 'auto',
                curtainFabric: normalizedItem.curtainFabric === 'sheer' ? 'sheer' : 'cloth',
                unboundPosition: Number.isFinite(normalizedItem.unboundPosition)
                  ? Math.max(0, Math.min(100, normalizedItem.unboundPosition))
                  : 0,
              }
            : {}),
          ...(editorHost.isVacuumShortcutMode
            ? {}
            : {
                clickAction: editorHost.normalizeClickAction(normalizedItem.clickAction),
              }),

          iconSize: editorHost.isVacuumMode
            ? Number.isFinite(normalizedItem.iconSize) && normalizedItem.iconSize > 0
              ? normalizedItem.iconSize
              : buttonIconSize(size)
            : buttonIconSize(size),
        }
      }),
  )
}

export function renderStatusRuleSection(
  deps: PanelSectionsDeps,
  statusSettingsSectionElement: any,
  statusItem: any,
  { deviceId: statusDeviceId = statusItem.deviceId, standardOnly: isStandardOnly = false } = {},
) {
  const { editorHost, closeAddDialog, refreshEditorPreview, createSettingRow, renderPanel } = deps
  statusSettingsSectionElement.className += ' i3d-status-settings'
  statusSettingsSectionElement.append(
    editorHost.createElement(
      'p',
      'i3d-note',
      '正常绿灯、提醒橙灯，均为呼吸效果；未知状态显示稳定灰灯。未设置任何规则时不显示指示灯。',
    ),
  )
  // 选择实体时若该实体只有瞬时事件（button/scene/event），在这里给出原因而不是打开条件弹窗。
  const statusSectionErrorElement = editorHost.createElement('p', 'i3d-error')
  statusSectionErrorElement.setAttribute('role', 'alert')
  statusSectionErrorElement.hidden = true
  statusSettingsSectionElement.append(statusSectionErrorElement)
  const deviceStatusChoicesProvider =
      // 行内分支优先 `deviceIndicatorChoices`（含域状态表），不可用时退化到二进制状态表。
      typeof deviceIndicatorChoices == 'function'
        ? deviceIndicatorChoices
        : typeof deviceStatusChoices == 'function'
          ? deviceStatusChoices
          : (statusEntityRecord: { entityId?: string } = {}) => {
              const entityDomain = String(statusEntityRecord.entityId || '').split('.')[0]
              return ['binary_sensor', 'switch', 'input_boolean', 'light', 'fan'].includes(entityDomain)
                ? {
                    options: [
                      {
                        value: 'on',
                        label: '开启',
                      },
                      {
                        value: 'off',
                        label: '关闭',
                      },
                    ],
                    reminderValue: 'on',
                  }
                : null
            },
    statusRuleProvider =
      typeof defaultDeviceStatusRule == 'function'
        ? defaultDeviceStatusRule
        : (statusFallbackEntity: any, statusRuleKey: any, statusRuleMode: any) => {
            const statusChoiceDefinition = deviceStatusChoicesProvider(statusFallbackEntity, statusRuleKey)
            if (!statusChoiceDefinition) return null
            const reminderValue =
              statusRuleMode === 'health'
                ? ((statusChoiceDefinition as any).reminderValue ?? statusChoiceDefinition.options[0].value)
                : statusChoiceDefinition.options[0].value
            return {
              entityId: statusFallbackEntity.entityId,
              active: reminderValue,
              inactive: statusChoiceDefinition.options.find(
                (nonReminderChoice) => nonReminderChoice.value !== reminderValue,
              )!.value,
            }
          },
    readHealthRules = () =>
      Array.isArray(statusItem.statusRules?.health)
        ? statusItem.statusRules.health
        : statusItem.statusRules?.health
          ? [statusItem.statusRules.health]
          : [],
    resolveCatalogEntry = (probedEntityId: any) =>
      editorHost.entities.find((entityProbe: any) => entityProbe.entityId === probedEntityId) || {
        entityId: probedEntityId,
      },
    resolveEntityState = (stateEntityId: any) =>
      editorHost.latestStates?.get?.(stateEntityId) ??
      editorHost.latestStates?.[stateEntityId] ??
      editorHost.states?.get?.(stateEntityId) ??
      editorHost.states?.[stateEntityId],
    refreshStatusRules = () => {
      const scrollTop = editorHost.panelElement.scrollTop
      refreshEditorPreview()
      renderPanel()
      editorHost.panelElement.scrollTop = scrollTop
    },
    canRefreshItem = (itemGeneration: any) =>
      !editorHost.isDisposed &&
      editorHost.isAccessAllowed &&
      itemGeneration === editorHost.pickerGeneration &&
      editorHost.getItemList().includes(statusItem),
    writeStatusRule = (ruleKind: any, ruleIndex: any, ruleValue: any) => {
      const statusRulesDraft = {
        ...statusItem.statusRules,
      }
      if (ruleKind === 'power') ruleValue ? (statusRulesDraft.power = ruleValue) : delete statusRulesDraft.power
      else {
        const slice = readHealthRules().slice()
        ruleValue ? (slice[ruleIndex] = ruleValue) : slice.splice(ruleIndex, 1)
        slice.length ? (statusRulesDraft.health = slice) : delete statusRulesDraft.health
      }
      Object.keys(statusRulesDraft).length ? (statusItem.statusRules = statusRulesDraft) : delete statusItem.statusRules
      refreshStatusRules()
    },
    openCustomStatusDialog = (dialogRuleKind: any, dialogRuleIndex: any, statusEntity: any, dialogGeneration: any) => {
      if (!canRefreshItem(dialogGeneration) || editorHost.addDialogState) return
      const statusDialogElement = editorHost.createElement(
        'dialog',
        'settings-dialog i3d-add-dialog i3d-indicator-dialog',
      )
      editorHost.addDialogState = statusDialogElement
      statusDialogElement.setAttribute('aria-label', '设置指示灯条件')
      const statusDialogHeadingElement = editorHost.createElement('div', 'dialog-heading')
      statusDialogHeadingElement.append(editorHost.createElement('h2', '', '设置指示灯条件'))
      const statusDialogBodyElement = editorHost.createElement('div', 'i3d-add-dialog-body'),
        catalogEntry = resolveCatalogEntry(statusEntity.entityId),
        entityState = resolveEntityState(statusEntity.entityId),
        entityStateText = (entityState?.newState || entityState)?.state,
        entityStateAttributes = (entityState?.newState || entityState)?.attributes
      statusDialogBodyElement.append(
        editorHost.createElement('strong', '', catalogEntityLabel(editorHost, statusEntity.entityId) || '已绑定实体'),
        editorHost.createElement(
          'p',
          'i3d-indicator-current',
          'HA 当前值：' +
            (entityStateText ?? '尚未取得') +
            (entityStateAttributes?.unit_of_measurement ? ' ' + entityStateAttributes.unit_of_measurement : ''),
        ),
      )
      const statusConditionEditor = indicatorConditionFields({
        body: statusDialogBodyElement,
        node: editorHost.createElement,
        field: createSettingRow,
        entity: catalogEntry,
        raw: entityState,
        rule: statusEntity,
        role: dialogRuleKind,
      })
      const statusDialogErrorElement = editorHost.createElement('p', 'i3d-error')
      statusDialogErrorElement.setAttribute('role', 'status')
      statusDialogBodyElement.append(statusDialogErrorElement)
      const confirmStatusValuesButton = editorHost.createButton('确定', () => {
        if (!canRefreshItem(dialogGeneration)) {
          closeAddDialog()
          return
        }
        let statusRule
        try {
          statusRule = statusConditionEditor.readRule()
        } catch (statusRuleError: any) {
          statusDialogErrorElement.textContent = statusRuleError.message
          return
        }
        closeAddDialog()
        writeStatusRule(dialogRuleKind, dialogRuleIndex, statusRule)
      })
      confirmStatusValuesButton.className = 'primary'
      const statusDialogActionsElement = editorHost.createElement('div', 'dialog-actions')
      statusDialogActionsElement.append(editorHost.createButton('取消', closeAddDialog), confirmStatusValuesButton)
      statusDialogElement.append(statusDialogHeadingElement, statusDialogBodyElement, statusDialogActionsElement)
      editorHost.editorDialogElement.append(statusDialogElement)
      statusDialogElement.addEventListener('cancel', (statusDialogCancelEvent: any) => {
        statusDialogCancelEvent.preventDefault(), closeAddDialog()
      })
      statusDialogElement.showModal()
    },
    openStatusEntityPicker = async (pickerRuleKind: any, pickerRuleIndex: any, statusPickerGeneration: any) => {
      if (!editorHost.isAccessAllowed || editorHost.isDisposed || !statusDeviceId) return
      const ruleRefreshGeneration = ++editorHost.pickerGeneration
      editorHost.pickerHandle?.close()
      editorHost.errorMessageElement.textContent = ''
      statusSectionErrorElement.textContent = ''
      statusSectionErrorElement.hidden = true
      const existingRule =
          pickerRuleKind === 'power' ? statusItem.statusRules?.power : readHealthRules()[pickerRuleIndex],
        usedEntityIds = (entryProbe: any) =>
          (entryProbe.deviceId || entryProbe.device_id) === statusDeviceId &&
          !entryProbe.disabledBy &&
          !entryProbe.disabled_by &&
          entryProbe.enabled !== false &&
          !['disabled', 'missing'].includes(entryProbe.status) &&
          (!isStandardOnly || !!deviceStatusChoicesProvider(entryProbe, resolveEntityState(entryProbe.entityId))) &&
          (pickerRuleKind !== 'health' ||
            !readHealthRules().some(
              (pickedEntity: any, pickedEntry: any) =>
                pickedEntry !== pickerRuleIndex && pickedEntity.entityId === entryProbe.entityId,
            ))
      let isRefreshingRules = false
      try {
        if (!editorHost.pickers?.entity) throw new Error('实体选择器尚未准备好，请刷新页面。')
        const statusPicker = await editorHost.pickers.entity({
          trigger: statusPickerGeneration,
          current: existingRule?.entityId || '',
          deviceKind: 'device-status',
          title: pickerRuleKind === 'health' ? '选择提醒实体' : '选择亮灭依据',
          entityFilter: usedEntityIds,
          onSelect(selectedEntity: any, selectedEntry: any) {
            if (isRefreshingRules || !canRefreshItem(ruleRefreshGeneration)) return
            if (!selectedEntity) {
              isRefreshingRules = true
              existingRule && writeStatusRule(pickerRuleKind, pickerRuleIndex, null)
              return
            }
            const resolvedCatalogEntry =
              selectedEntry?.entityId === selectedEntity ? selectedEntry : resolveCatalogEntry(selectedEntity)
            if (!usedEntityIds(resolvedCatalogEntry)) return
            const selectedEntitySupport = indicatorEntitySupport(
              resolvedCatalogEntry,
              resolveEntityState(selectedEntity),
            )
            if (!selectedEntitySupport.supported) {
              statusSectionErrorElement.textContent = selectedEntitySupport.reason
              statusSectionErrorElement.hidden = false
              return
            }
            if (
              ((isRefreshingRules = true),
              (editorHost.entities = [
                ...editorHost.entities.filter(
                  (catalogEntityProbe: any) => catalogEntityProbe.entityId !== selectedEntity,
                ),
                resolvedCatalogEntry,
              ]),
              existingRule?.entityId === selectedEntity)
            )
              return
            const healthRuleRecord = statusRuleProvider(
              resolvedCatalogEntry,
              resolveEntityState(selectedEntity),
              pickerRuleKind,
            )
            healthRuleRecord
              ? writeStatusRule(pickerRuleKind, pickerRuleIndex, healthRuleRecord)
              : isStandardOnly ||
                openCustomStatusDialog(
                  pickerRuleKind,
                  pickerRuleIndex,
                  {
                    entityId: selectedEntity,
                  },
                  ruleRefreshGeneration,
                )
          },
        })
        canRefreshItem(ruleRefreshGeneration) ? (editorHost.pickerHandle = statusPicker) : statusPicker?.close()
      } catch (statusPickerError: any) {
        canRefreshItem(ruleRefreshGeneration) &&
          (editorHost.errorMessageElement.textContent = statusPickerError.message)
      }
    },
    writeRuleRow = (rowRuleKind: any, rowRuleIndex: any, ruleEntity: any) => {
      const ruleCatalogEntry = resolveCatalogEntry(ruleEntity?.entityId),
        ruleCatalogName = catalogEntityLabel(editorHost, ruleEntity?.entityId),
        // 按钮只印实体名，不印实体 ID（`sensor.xxx` 对用户没有语义）；ID 进 `title`。
        statusEntityIdText = ruleCatalogName || (ruleEntity ? '已绑定实体' : '未选择实体'),
        statusRuleRowElement = editorHost.createElement('div', 'i3d-status-rule'),
        ruleValueInputElement = editorHost.createButton(
          '',
          () => void openStatusEntityPicker(rowRuleKind, rowRuleIndex, ruleValueInputElement),
        )
      if (
        ((ruleValueInputElement.className = 'i3d-picker-button'),
        ruleValueInputElement.append(
          editorHost.createElement('span', '', ruleEntity ? statusEntityIdText : '不设置 · 选择实体'),
        ),
        ruleValueInputElement.setAttribute(
          'aria-label',
          rowRuleKind === 'power' ? '电源状态实体' : '提醒实体 ' + (rowRuleIndex + 1),
        ),
        // 悬停仍要给排障留 ID：`title` 用实体 ID，按钮文案只印名字。
        (ruleValueInputElement.title = ruleEntity?.entityId || statusEntityIdText),
        (ruleValueInputElement.disabled = !statusDeviceId),
        statusRuleRowElement.append(ruleValueInputElement),
        !ruleEntity)
      ) {
        statusRuleRowElement.className += ' is-empty'
        statusSettingsSectionElement.append(statusRuleRowElement)
        return
      }
      const choiceDefinition = deviceStatusChoicesProvider(ruleCatalogEntry, resolveEntityState(ruleEntity.entityId)),
        // 单值写成字符串或数组都合法，行内判断等价处理。
        readSingleRuleValue = (ruleValue: any) =>
          Array.isArray(ruleValue) && ruleValue.length === 1 ? ruleValue[0] : ruleValue,
        activeRuleValue = readSingleRuleValue(ruleEntity.active),
        inactiveRuleValue = readSingleRuleValue(ruleEntity.inactive)
      if (
        choiceDefinition?.options.length === 2 &&
        activeRuleValue !== inactiveRuleValue &&
        choiceDefinition.options.some((activeChoiceProbe) => activeChoiceProbe.value === activeRuleValue) &&
        choiceDefinition.options.some((inactiveChoiceProbe) => inactiveChoiceProbe.value === inactiveRuleValue)
      ) {
        const ruleDefaultButton = editorHost.createElement('select')
        ruleDefaultButton.setAttribute(
          'aria-label',
          rowRuleKind === 'power' ? statusEntityIdText + '亮灯条件' : statusEntityIdText + '提醒条件',
        )
        for (const { value: optionValue, label: optionLabel } of choiceDefinition.options) {
          const reminderOptionElement = editorHost.createElement(
            'option',
            '',
            optionLabel + '时' + (rowRuleKind === 'power' ? '亮灯' : '提醒'),
          )
          reminderOptionElement.value = optionValue
          ruleDefaultButton.append(reminderOptionElement)
        }
        ruleDefaultButton.value = activeRuleValue
        ruleDefaultButton.addEventListener('change', () => {
          const inactiveOptionValue = ruleDefaultButton.value,
            inactiveOption = choiceDefinition.options.find(
              (otherOptionProbe) => otherOptionProbe.value !== inactiveOptionValue,
            )?.value
          !inactiveOption ||
            !choiceDefinition.options.some(
              (matchingOptionProbe) => matchingOptionProbe.value === inactiveOptionValue,
            ) ||
            (Object.assign(ruleEntity, {
              active: inactiveOptionValue,
              inactive: inactiveOption,
            }),
            refreshEditorPreview())
        })
        statusRuleRowElement.append(ruleDefaultButton)
      } else {
        if (isStandardOnly && !choiceDefinition)
          statusRuleRowElement.append(editorHost.createElement('span', 'i3d-note', '状态暂不可识别，请重新选择实体。'))
        else {
          const ruleActionsElement = editorHost.createButton('设置匹配条件', () =>
            openCustomStatusDialog(rowRuleKind, rowRuleIndex, ruleEntity, ++editorHost.pickerGeneration),
          )
          ruleActionsElement.setAttribute('aria-label', '设置' + statusEntityIdText + '匹配条件')
          statusRuleRowElement.append(ruleActionsElement)
        }
      }
      const pickerCloseButton = editorHost.createButton('×', () => {
        editorHost.pickerGeneration++
        editorHost.pickerHandle?.close()
        writeStatusRule(rowRuleKind, rowRuleIndex, null)
      })
      pickerCloseButton.className = 'i3d-status-remove'
      pickerCloseButton.title = rowRuleKind === 'power' ? '移除亮灭依据' : '删除' + statusEntityIdText + '提醒'
      pickerCloseButton.setAttribute('aria-label', pickerCloseButton.title)
      statusRuleRowElement.append(pickerCloseButton)
      // 数值规则在行内给出一句可读摘要，避免每次都要打开弹窗确认阈值。
      if (ruleEntity.kind === 'numeric') {
        const ruleUnit = ruleCatalogEntry.attributes?.unit_of_measurement || '',
          operatorLabels = NUMERIC_OPERATORS as Record<string, string>,
          formatRuleCondition = (ruleCondition: any) =>
            (operatorLabels[ruleCondition.operator] || '?') + ' ' + ruleCondition.value + ruleUnit,
          ruleSummaryElement = editorHost.createElement(
            'p',
            'i3d-status-rule-summary',
            (rowRuleKind === 'health' ? '提醒' : '亮灯') +
              '：' +
              formatRuleCondition(ruleEntity.active) +
              '；' +
              (rowRuleKind === 'health' ? '恢复' : '灭灯') +
              '：' +
              formatRuleCondition(ruleEntity.inactive),
          )
        ruleSummaryElement.title = ruleSummaryElement.textContent
        statusRuleRowElement.append(ruleSummaryElement)
      }
      statusSettingsSectionElement.append(statusRuleRowElement)
    }
  statusSettingsSectionElement.append(editorHost.createElement('p', 'i3d-status-label', '亮灭依据（可选）'))
  writeRuleRow('power', 0, statusItem.statusRules?.power)
  statusSettingsSectionElement.append(editorHost.createElement('p', 'i3d-status-label', '提醒条件'))
  readHealthRules().forEach((healthRuleEntity: any, healthRuleIndex: any) =>
    writeRuleRow('health', healthRuleIndex, healthRuleEntity),
  )
  const addRuleButtonElement = editorHost.createButton(
    '＋ 添加提醒',
    () => void openStatusEntityPicker('health', readHealthRules().length, addRuleButtonElement),
  )
  addRuleButtonElement.disabled = !statusDeviceId
  addRuleButtonElement.className = 'i3d-status-add'
  statusSettingsSectionElement.append(addRuleButtonElement)
  statusSettingsSectionElement.append(
    editorHost.createElement(
      'p',
      'i3d-note',
      '任一提醒条件触发时优先亮橙灯；没有提醒时，按亮灭依据亮灯或熄灭。不设置亮灭依据则只看提醒条件。',
    ),
  )
}

export function renderCurtainGroupSection(deps: PanelSectionsDeps, curtainGroup: any) {
  // 只解构本函数用到的子集（解构全集会被 no-unused-vars 判红）。
  const {
    editorHost,
    refreshEditorPreview,
    renderPanel,
    createConfigSection,
    createConfigRow,
    createSettingRow,
    createSelectRow,
    createNumberRow,
    createSizeRow,
    syncLinkedIconSize,
    openCurtainGroupBatchApplyDialog,
  } = deps
  const groupEntrySectionElement = createConfigSection('组合入口'),
    groupNameRowElement = createConfigRow(groupEntrySectionElement),
    groupNameInputElement = editorHost.createElement('input')
  groupNameInputElement.value = curtainGroup.label || '双层窗帘'
  groupNameInputElement.maxLength = 128
  groupNameInputElement.addEventListener('change', () => {
    ;(curtainGroup.label = groupNameInputElement.value.trim() || '双层窗帘'), refreshEditorPreview()
  })
  createSettingRow(groupNameRowElement, '组合名称', groupNameInputElement)
  groupEntrySectionElement.append(
    editorHost.createElement(
      'p',
      'i3d-note',
      '双图标各自显示状态，共用点击范围。名称只用于配置和弹窗，不在户型上显示。',
    ),
  )
  const memberItemList = curtainGroup.memberIds.map((memberId: any) =>
      editorHost.getItemList().find((memberItemProbe: any) => memberItemProbe.id === memberId),
    ),
    memberSectionElement = createConfigSection('组合成员'),
    memberActionsElement = editorHost.createElement('div', 'i3d-group-member-actions')
  memberSectionElement.append(memberActionsElement)
  memberItemList.forEach((memberItem: any, memberIndex: any) =>
    memberActionsElement.append(
      editorHost.createButton(
        (memberIndex === 0 ? '左图标 / 上控制区' : '右图标 / 下控制区') +
          '：' +
          (memberItem.label || '窗帘') +
          ' · 编辑',
        () => {
          ;(editorHost.text = memberItem.id),
            (editorHost.selectedCurtainGroupId = memberItem.id),
            refreshEditorPreview(),
            renderPanel()
        },
      ),
    ),
  )
  memberActionsElement.append(
    editorHost.createButton('交换两层顺序', () => {
      curtainGroup.memberIds.reverse(), refreshEditorPreview(), renderPanel()
    }),
  )
  const behaviorSectionElement = createConfigSection('交互行为')
  createSelectRow(
    behaviorSectionElement,
    '弹窗布局',
    [
      ['horizontal', '左右布局'],
      ['vertical', '上下布局'],
    ],
    curtainGroup.panelLayout || 'horizontal',
    (pickedPanelLayout: any) => {
      ;(curtainGroup.panelLayout = pickedPanelLayout), refreshEditorPreview()
    },
  )
  behaviorSectionElement.append(
    editorHost.createElement(
      'p',
      'i3d-note',
      '左右布局保持普通弹窗大小；上下布局增加高度。均跟随自定义弹窗缩放与位置。',
    ),
  )
  createSelectRow(
    behaviorSectionElement,
    '点击组合入口',
    [
      ['focus', '聚焦并显示控制'],
      ['panel', '仅显示控制'],
      ['turn-on-focus', '开合窗帘（打开时聚焦）'],
      ['turn-on', '仅开合窗帘'],
      ['turn-on-panel', '开合窗帘（打开时显示控制）'],
    ],
    curtainGroup.clickAction || 'focus',
    (pickedClickAction: any) => {
      ;(curtainGroup.clickAction = pickedClickAction), refreshEditorPreview()
    },
  )
  behaviorSectionElement.append(
    editorHost.createElement(
      'p',
      'i3d-note',
      '开关类行为：任一窗帘打开或半开时关闭两层，全部关闭时打开两层；运动中点击先停止。仅打开时执行所选聚焦或弹窗。',
    ),
  )
  const visibilityRowElement = editorHost.createElement('div', 'i3d-button-visibility-row')
  behaviorSectionElement.append(visibilityRowElement)
  for (const [visibilityFieldKey, visibilityFieldLabel, oppositeVisibilityKey] of [
    ['hiddenClickable', '隐藏（可点击）', 'buttonHidden'],
    ['buttonHidden', '隐藏（不可点击）', 'hiddenClickable'],
  ]) {
    const visibilityCheckboxElement = editorHost.createElement('input')
    visibilityCheckboxElement.type = 'checkbox'
    visibilityCheckboxElement.checked =
      curtainGroup[visibilityFieldKey] === true &&
      (visibilityFieldKey === 'buttonHidden' || curtainGroup.buttonHidden !== true)
    visibilityCheckboxElement.addEventListener('change', () => {
      ;(curtainGroup.visible = true),
        (curtainGroup[visibilityFieldKey] = visibilityCheckboxElement.checked),
        visibilityCheckboxElement.checked && (curtainGroup[oppositeVisibilityKey] = false),
        refreshEditorPreview(),
        renderPanel()
    })
    createSettingRow(visibilityRowElement, visibilityFieldLabel, visibilityCheckboxElement).parentElement.className +=
      ' i3d-hidden-clickable-setting'
  }
  const appearanceSectionElement = createConfigSection('按钮外观'),
    buttonSizeRowElement = createConfigRow(appearanceSectionElement),
    sizeGridElement = editorHost.createElement('div', 'i3d-coordinate-grid i3d-size-grid'),
    sizeDetailsElement = editorHost.createElement('details')
  sizeDetailsElement.append(editorHost.createElement('summary', '', '更多尺寸设置'), sizeGridElement)
  appearanceSectionElement.append(sizeDetailsElement)
  for (const [buttonSizeFieldKey, buttonSizeFieldLabel, buttonSizeDefaultValue] of [
    ['size', '按钮大小（px）', DEFAULT_BUTTON_SIZE],
    ['hitSize', '触控范围（px）', DEFAULT_BUTTON_SIZE],
  ]) {
    createSizeRow(
      buttonSizeFieldKey === 'size' ? buttonSizeRowElement : sizeGridElement,
      buttonSizeFieldLabel,
      () => curtainGroup[buttonSizeFieldKey] ?? buttonSizeDefaultValue,
      (nextSizeValue: any) => {
        curtainGroup[buttonSizeFieldKey] = nextSizeValue
        buttonSizeFieldKey === 'size' && syncLinkedIconSize(curtainGroup, nextSizeValue)
        refreshEditorPreview()
      },
    )
  }
  const buttonPositionSectionElement = createConfigSection('按钮位置'),
    buttonPositionGridElement = editorHost.createElement('div', 'i3d-coordinate-grid')
  buttonPositionSectionElement.append(buttonPositionGridElement)
  const anchorMemberItem = memberItemList[0],
    anchorCurtainModel = editorHost.sceneMetadata.floors
      .find((matchedFloor: any) => matchedFloor.id === curtainGroup.floorId)
      ?.curtains?.find((matchedCurtainModel: any) => matchedCurtainModel.id === anchorMemberItem.modelId)
  for (const [positionFieldKey, positionFieldLabel, positionMin, positionMax, positionStep] of [
    ['x', '位置 X', -1000000, 1000000, 1],
    ['y', '位置 Y', -1000000, 1000000, 1],
  ])
    createNumberRow(
      buttonPositionGridElement,
      positionFieldLabel,
      curtainGroup[positionFieldKey] ??
        anchorMemberItem[positionFieldKey] ??
        anchorCurtainModel?.[positionFieldKey] ??
        0,
      positionMin,
      positionMax,
      positionStep,
      (nextPositionValue: any) => {
        curtainGroup[positionFieldKey] = nextPositionValue
        refreshEditorPreview()
      },
    )
  buttonPositionGridElement.classList.add('i3d-height-grid')
  markerHeightControls(curtainGroup, {
    model: Boolean(anchorCurtainModel || anchorMemberItem),
    anchor:
      (Number(anchorMemberItem?.height) || Number(anchorCurtainModel?.height) || 0) +
      (Number(anchorMemberItem?.heightOffset) || 0),
    choose: (title, options, value, onChange) => {
      const row = editorHost.createElement('label', 'i3d-select-row')
      row.append(title)
      const select = editorHost.createElement('select')
      for (const [optionValue, optionLabel] of options) {
        const option = editorHost.createElement('option', '', optionLabel)
        option.value = optionValue
        select.append(option)
      }
      select.value = value
      select.addEventListener('change', () => onChange(select.value))
      row.append(select)
      buttonPositionGridElement.append(row)
    },
    number: (title, value, min, max, onChange) =>
      createNumberRow(buttonPositionGridElement, title, value, min, max, 0.1, (next: any) => {
        onChange(next)
        refreshEditorPreview()
      }),
    refresh: () => {
      refreshEditorPreview()
      renderPanel()
    },
  })
  buttonPositionSectionElement.append(
    editorHost.createButton('一键应用到其他组合窗帘', () => openCurtainGroupBatchApplyDialog(curtainGroup, true)),
  )
  buttonPositionSectionElement.append(
    editorHost.createButton('恢复跟随第一层入口', () => {
      for (const positionFieldName of ['x', 'y', 'height', 'heightOffset']) delete curtainGroup[positionFieldName]
      refreshEditorPreview(), renderPanel()
    }),
  )
  // 「聚焦视角」常驻展开：调整 / 预览 / 恢复要在任何分区状态下都能直接点到，不参与折叠。
  const focusSectionElement = createConfigSection('聚焦视角', { collapsible: false })
  focusSectionElement.className += ' i3d-focus-settings'
  const focusActionsElement = editorHost.createElement('div', 'i3d-focus-actions')
  focusSectionElement.append(focusActionsElement)
  const queueGroupCameraCommand = async (cameraCommandName: any, cameraCommandPayload: any = undefined) => {
    const cameraCommandGeneration = ++editorHost.num,
      isFocalLengthCommand = cameraCommandName === 'focus-focal-length',
      previousCameraQueue = editorHost.cameraCommandQueue
    let resolveCameraCommand
    editorHost.cameraCommandQueue = new Promise((finishCameraCommand) => {
      resolveCameraCommand = finishCameraCommand
    })
    isFocalLengthCommand || ((editorHost.isCameraCommandPending = true), renderPanel())
    // 同设备面板：预览刷新后不能静默 return。
    const isCommandStale = () => !editorHost.isDisposed && cameraCommandGeneration !== editorHost.num
    const reportStaleCommand = () => {
      editorHost.isDisposed || (editorHost.errorMessageElement.textContent = '预览已刷新，请重新调整视角。')
    }
    let commandSucceeded = false
    try {
      if ((await previousCameraQueue, editorHost.isDisposed)) return false
      if (isCommandStale()) return (reportStaleCommand(), false)
      const focusCommand = await editorHost.editorRuntime.focusCommand(
        cameraCommandName,
        curtainGroupEntryId(curtainGroup),
        cameraCommandPayload,
      )
      if (editorHost.isDisposed) return false
      if (isCommandStale()) return (reportStaleCommand(), false)
      cameraCommandName === 'save-light-camera'
        ? ((curtainGroup.focusCamera = focusCommand.camera),
          (editorHost.isCameraEditing = false),
          (editorHost.pendingCameraDraft = null),
          refreshEditorPreview())
        : cameraCommandName === 'cancel-light-camera'
          ? ((editorHost.isCameraEditing = false), (editorHost.pendingCameraDraft = null))
          : ((editorHost.isCameraEditing = true), (editorHost.pendingCameraDraft = focusCommand.camera))
      commandSucceeded = true
    } catch (cameraError: any) {
      editorHost.isDisposed || (editorHost.errorMessageElement.textContent = cameraError.message)
    } finally {
      // 清 pending 标志，放行按钮。
      resolveCameraCommand!()
      !editorHost.isDisposed && !isFocalLengthCommand && ((editorHost.isCameraCommandPending = false), renderPanel())
    }
    return commandSucceeded
  }
  if (editorHost.isCameraEditing) {
    const entrySectionElement = editorHost.createButton(
      '保存视角',
      () => void queueGroupCameraCommand('save-light-camera'),
    )
    entrySectionElement.className = 'primary'
    focusActionsElement.append(
      entrySectionElement,
      editorHost.createButton('取消调整', () => void queueGroupCameraCommand('cancel-light-camera')),
    )
    const projectionGroupElement = editorHost.createElement('div', 'i3d-focus-actions')
    projectionGroupElement.setAttribute('role', 'group')
    projectionGroupElement.setAttribute('aria-label', '聚焦投影')
    focusSectionElement.append(projectionGroupElement)
    for (const [projectionMode, projectionModeLabel] of [
      ['orthographic', '正交'],
      ['perspective', '透视'],
    ]) {
      const projectionButtonElement = editorHost.createButton(
        projectionModeLabel,
        () => void queueGroupCameraCommand('focus-projection', projectionMode),
      )
      projectionButtonElement.setAttribute(
        'aria-pressed',
        String((editorHost.pendingCameraDraft?.mode || 'orthographic') === projectionMode),
      )
      projectionGroupElement.append(projectionButtonElement)
    }
    const focalLengthInputElement = createNumberRow(
      focusSectionElement,
      '焦段（mm）',
      Math.round(editorHost.pendingCameraDraft?.focalLength || 50),
      18,
      120,
      1,
      (nextFocalLength: any) => void queueGroupCameraCommand('focus-focal-length', nextFocalLength),
    )
    focalLengthInputElement.disabled = editorHost.pendingCameraDraft?.mode !== 'perspective'
  } else {
    focusActionsElement.append(
      editorHost.createButton(
        curtainGroup.focusCamera ? '调整视角' : '设置视角',
        () => void queueGroupCameraCommand('edit-light-camera'),
      ),
      editorHost.createButton('预览聚焦', () => void queueGroupCameraCommand('preview-light-camera')),
    )
    const resetFocusButtonElement = editorHost.createButton('恢复自动聚焦', async () => {
      const cameraCancelled = await queueGroupCameraCommand('cancel-light-camera')
      if (!cameraCancelled) return
      delete curtainGroup.focusCamera
      refreshEditorPreview()
      renderPanel()
    })
    resetFocusButtonElement.className = 'i3d-focus-reset'
    resetFocusButtonElement.disabled = !curtainGroup.focusCamera
    focusSectionElement.append(resetFocusButtonElement)
  }
  const dissolveGroupButton = editorHost.createButton('解除组合', () => {
    editorHost.draftProperties.environment.curtainGroups = editorHost
      .getCurtainGroupList()
      .filter((remainingGroupProbe: any) => remainingGroupProbe.id !== curtainGroup.id)
    editorHost.text = curtainGroup.memberIds[0]
    editorHost.selectedCurtainGroupId = ''
    refreshEditorPreview()
    renderPanel()
  })
  // 「解除组合」是组合关系上的移除出口，与「绑定管理」的删除按钮同一套配色。
  dissolveGroupButton.className = 'i3d-remove-light'
  createConfigSection('组合管理').append(
    editorHost.createElement(
      'p',
      'i3d-note',
      '解除组合仅移除组合关系，恢复两层各自的入口、位置、聚焦视角与图标；不会删除模型或设备。',
    ),
    dissolveGroupButton,
  )
  for (const lockedControlElement of editorHost.panelElement.querySelectorAll('input, select, button'))
    (editorHost.isCameraCommandPending ||
      (editorHost.isCameraEditing && !lockedControlElement.closest('.i3d-focus-settings'))) &&
      (lockedControlElement.disabled = true)
}

export function renderLightCombinationSection(deps: PanelSectionsDeps, combination: any) {
  const {
    editorHost,
    refreshEditorPreview,
    renderPanel,
    createConfigSection,
    createConfigRow,
    createSettingRow,
    createSelectRow,
    createNumberRow,
    createSizeRow,
    syncLinkedIconSize,
    openLightCombinationDialog,
  } = deps
  const allLightEntries = lightEntries(
    {
      lights: editorHost.getItemList() || [],
      lightCombinations: editorHost.getLightCombinationList?.() || editorHost.draftProperties.lightCombinations || [],
    },
    (lightItem: any) => editorLightIncompatible(editorHost, lightItem),
  )
  const lightsById = new Map((editorHost.getItemList() || []).map((lightItem: any) => [lightItem.id, lightItem]))
  const memberCandidates = allLightEntries.filter(
    (entry: any) => entry.floorId === combination.floorId && !entry.isLightCombination && entry.id !== combination.id,
  )
  const entrySection = createConfigSection('组合入口')
  const nameRow = createConfigRow(entrySection)
  const nameInput = editorHost.createElement('input')
  nameInput.value = combination.label || '灯光组合'
  nameInput.maxLength = 128
  nameInput.addEventListener('change', () => {
    combination.label = nameInput.value.trim() || '灯光组合'
    nameInput.value = combination.label
    refreshEditorPreview()
  })
  createSettingRow(nameRow, '组合名称', nameInput)
  entrySection.append(editorHost.createElement('p', 'i3d-note', '共用一个图标和独立聚焦视角，原按钮设置保留。'))
  const memberSection = createConfigSection('组合成员')
  const memberActions = editorHost.createElement('div', 'i3d-group-member-actions')
  const comboList = editorHost.createElement('div', 'i3d-combo-list')
  const rerenderComboSection = () => {
    const scrollTop = comboList.scrollTop
    refreshEditorPreview()
    renderPanel()
    const nextList = editorHost.panelElement.querySelector?.('.i3d-combo-list')
    if (nextList) nextList.scrollTop = scrollTop
  }
  combination.memberIds.forEach((memberId: string, memberIndex: number) => {
    const memberItem: any = lightsById.get(memberId) || { id: memberId, label: memberId }
    const row = editorHost.createElement('div', 'i3d-combo-row')
    const editButton = editorHost.createButton(memberItem.label || memberItem.entityId || '灯光', () => {
      editorHost.text = memberItem.id
      rerenderComboSection()
    })
    editButton.title = `编辑 ${editButton.textContent} · ${memberItem.entityId || '未绑定'}`
    row.append(editButton)
    for (const offset of [-1, 1]) {
      const targetIndex = memberIndex + offset
      const moveButton = editorHost.createButton(offset < 0 ? '↑' : '↓', () => {
        combination.memberIds.splice(memberIndex, 1)
        combination.memberIds.splice(targetIndex, 0, memberId)
        rerenderComboSection()
      })
      moveButton.disabled = targetIndex < 0 || targetIndex >= combination.memberIds.length
      moveButton.setAttribute('aria-label', `${offset < 0 ? '上移' : '下移'}${editButton.textContent}`)
      row.append(moveButton)
    }
    row.append(
      editorHost.createButton('移出', () => {
        editorHost.text =
          ungroupLight(editorHost.draftProperties, combination, memberId) || combination.memberIds[0] || ''
        rerenderComboSection()
      }),
    )
    comboList.append(row)
  })
  memberActions.append(
    editorHost.createElement(
      'p',
      'i3d-note',
      `每组 2～${MAX_COMBINATION_LIGHTS} 盏。点击灯名编辑，箭头调整顺序。移出后恢复原按钮，少于两盏时自动解散。`,
    ),
    comboList,
  )
  const addMemberButton = editorHost.createButton('添加成员', () => {
    if (openLightCombinationDialog) openLightCombinationDialog(combination, true)
  })
  const reachedMemberLimit = (combination.memberIds?.length || 0) >= MAX_COMBINATION_LIGHTS
  addMemberButton.disabled = reachedMemberLimit || !memberCandidates.length
  addMemberButton.setAttribute('aria-haspopup', 'dialog')
  if (reachedMemberLimit) addMemberButton.title = `每组最多 ${MAX_COMBINATION_LIGHTS} 盏灯`
  else if (!memberCandidates.length) addMemberButton.title = '本层没有其他未组合的灯光'
  memberActions.append(addMemberButton)
  memberSection.append(memberActions)
  const behaviorSection = createConfigSection('交互行为')
  createSelectRow(
    behaviorSection,
    '点击组合入口',
    [
      ['focus', '聚焦并显示控制'],
      ['panel', '仅显示控制'],
    ],
    combination.clickAction || 'focus',
    (pickedClickAction: any) => {
      combination.clickAction = pickedClickAction
      refreshEditorPreview()
    },
  )
  const adjustTurnsOnCheckbox = editorHost.createElement('input')
  adjustTurnsOnCheckbox.type = 'checkbox'
  adjustTurnsOnCheckbox.checked = combination.adjustTurnsOn === true
  adjustTurnsOnCheckbox.addEventListener('change', () => {
    combination.adjustTurnsOn = adjustTurnsOnCheckbox.checked
    refreshEditorPreview()
  })
  createSettingRow(behaviorSection, '调节时自动开启已关闭的灯', adjustTurnsOnCheckbox)
  const visibilityRow = editorHost.createElement('div', 'i3d-button-visibility-row')
  behaviorSection.append(visibilityRow)
  for (const [fieldKey, fieldLabel, oppositeKey] of [
    ['hiddenClickable', '隐藏（可点击）', 'buttonHidden'],
    ['buttonHidden', '隐藏（不可点击）', 'hiddenClickable'],
  ] as const) {
    const checkbox = editorHost.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.checked =
      combination[fieldKey] === true && (fieldKey === 'buttonHidden' || combination.buttonHidden !== true)
    checkbox.addEventListener('change', () => {
      combination[fieldKey] = checkbox.checked
      if (checkbox.checked) combination[oppositeKey] = false
      refreshEditorPreview()
      renderPanel()
    })
    const rowElement = createSettingRow(visibilityRow, fieldLabel, checkbox)
    if (rowElement?.parentElement) rowElement.parentElement.className += ' i3d-hidden-clickable-setting'
  }
  const appearanceSection = createConfigSection('按钮外观')
  const appearanceRow = createConfigRow(appearanceSection)
  const sizeGrid = editorHost.createElement('div', 'i3d-coordinate-grid i3d-size-grid')
  const sizeDetails = editorHost.createElement('details')
  sizeDetails.append(editorHost.createElement('summary', '', '更多尺寸设置'), sizeGrid)
  appearanceSection.append(sizeDetails)
  for (const [fieldKey, fieldLabel, defaultValue] of [
    ['size', '按钮大小（px）', DEFAULT_BUTTON_SIZE],
    ['iconSize', '图标大小（px）', buttonIconSize(defaultValueOf(combination.size, DEFAULT_BUTTON_SIZE))],
    ['hitSize', '触控范围（px）', DEFAULT_BUTTON_SIZE],
  ] as const) {
    createSizeRow(
      fieldKey === 'size' ? appearanceRow : sizeGrid,
      fieldLabel,
      () => combination[fieldKey] ?? defaultValue,
      (nextSize: any) => {
        combination[fieldKey] = nextSize
        if (fieldKey === 'size') syncLinkedIconSize(combination, nextSize)
        refreshEditorPreview()
      },
    )
  }
  const positionSection = createConfigSection('按钮位置')
  const positionGrid = editorHost.createElement('div', 'i3d-coordinate-grid')
  positionSection.append(positionGrid)
  const anchorLight: any = lightsById.get(combination.memberIds[0]) || {}
  for (const [fieldKey, fieldLabel, min, max, step] of [
    ['x', '位置 X', -1000000, 1000000, 1],
    ['y', '位置 Y', -1000000, 1000000, 1],
  ] as const) {
    createNumberRow(
      positionGrid,
      fieldLabel,
      combination[fieldKey] ?? anchorLight[fieldKey] ?? 0,
      min,
      max,
      step,
      (nextValue: any) => {
        combination[fieldKey] = nextValue
        refreshEditorPreview()
      },
    )
  }
  positionGrid.classList.add('i3d-height-grid')
  markerHeightControls(combination, {
    model: false,
    anchor: (Number(combination.height) || Number(anchorLight.height) || 0) + (Number(combination.heightOffset) || 0),
    choose: (title, options, value, onChange) => {
      const row = editorHost.createElement('label', 'i3d-select-row')
      row.append(title)
      const select = editorHost.createElement('select')
      for (const [optionValue, optionLabel] of options) {
        const option = editorHost.createElement('option', '', optionLabel)
        option.value = optionValue
        select.append(option)
      }
      select.value = value
      select.addEventListener('change', () => onChange(select.value))
      row.append(select)
      positionGrid.append(row)
    },
    number: (title, value, min, max, onChange) =>
      createNumberRow(positionGrid, title, value, min, max, 0.1, (next: any) => {
        onChange(next)
        refreshEditorPreview()
      }),
    refresh: () => {
      refreshEditorPreview()
      renderPanel()
    },
  })
  const focusSection = createConfigSection('聚焦视角', { collapsible: false })
  focusSection.className += ' i3d-focus-settings'
  const focusActions = editorHost.createElement('div', 'i3d-focus-actions')
  focusSection.append(focusActions)
  const queueComboCameraCommand = async (cameraCommandName: any, cameraCommandPayload: any = undefined) => {
    const generation = ++editorHost.num
    const isFocalLengthCommand = cameraCommandName === 'focus-focal-length'
    const previousQueue = editorHost.cameraCommandQueue
    let resolveCommand: (() => void) | undefined
    editorHost.cameraCommandQueue = new Promise((resolve: any) => {
      resolveCommand = resolve
    })
    if (!isFocalLengthCommand) {
      editorHost.isCameraCommandPending = true
      renderPanel()
    }
    const isStale = () => !editorHost.isDisposed && generation !== editorHost.num
    const reportStale = () => {
      if (!editorHost.isDisposed) editorHost.errorMessageElement.textContent = '预览已刷新，请重新调整视角。'
    }
    let commandSucceeded = false
    try {
      await previousQueue
      if (editorHost.isDisposed || isStale()) {
        if (isStale()) reportStale()
        return false
      }
      const focusCommand = await editorHost.editorRuntime.focusCommand(
        cameraCommandName,
        combination.id,
        cameraCommandPayload,
      )
      if (editorHost.isDisposed || isStale()) {
        if (isStale()) reportStale()
        return false
      }
      if (cameraCommandName === 'save-light-camera') {
        combination.focusCamera = focusCommand.camera
        editorHost.isCameraEditing = false
        editorHost.pendingCameraDraft = null
        refreshEditorPreview()
      } else if (cameraCommandName === 'cancel-light-camera') {
        editorHost.isCameraEditing = false
        editorHost.pendingCameraDraft = null
      } else if (cameraCommandName !== 'preview-light-camera') {
        editorHost.isCameraEditing = true
        editorHost.pendingCameraDraft = focusCommand.camera
      }
      commandSucceeded = true
    } catch (cameraError: any) {
      if (!editorHost.isDisposed) editorHost.errorMessageElement.textContent = cameraError.message
    } finally {
      resolveCommand?.()
      if (!editorHost.isDisposed && !isFocalLengthCommand) {
        editorHost.isCameraCommandPending = false
        renderPanel()
      }
    }
    return commandSucceeded
  }
  if (editorHost.isCameraEditing) {
    const saveButton = editorHost.createButton('保存视角', () => void queueComboCameraCommand('save-light-camera'))
    saveButton.className = 'primary'
    focusActions.append(
      saveButton,
      editorHost.createButton('取消调整', () => void queueComboCameraCommand('cancel-light-camera')),
    )
    const projectionGroup = editorHost.createElement('div', 'i3d-focus-actions')
    projectionGroup.setAttribute('role', 'group')
    projectionGroup.setAttribute('aria-label', '聚焦投影')
    focusSection.append(projectionGroup)
    for (const [mode, modeLabel] of [
      ['orthographic', '正交'],
      ['perspective', '透视'],
    ]) {
      const projectionButton = editorHost.createButton(
        modeLabel,
        () => void queueComboCameraCommand('focus-projection', mode),
      )
      projectionButton.setAttribute(
        'aria-pressed',
        String((editorHost.pendingCameraDraft?.mode || 'orthographic') === mode),
      )
      projectionGroup.append(projectionButton)
    }
    const focalLengthInput = createNumberRow(
      focusSection,
      '焦段（mm）',
      Math.round(editorHost.pendingCameraDraft?.focalLength || 50),
      18,
      120,
      1,
      (nextFocalLength: any) => void queueComboCameraCommand('focus-focal-length', nextFocalLength),
    )
    focalLengthInput.disabled = editorHost.pendingCameraDraft?.mode !== 'perspective'
  } else {
    focusActions.append(
      editorHost.createButton(
        combination.focusCamera ? '调整视角' : '设置视角',
        () => void queueComboCameraCommand('edit-light-camera'),
      ),
      editorHost.createButton('预览聚焦', () => void queueComboCameraCommand('preview-light-camera')),
    )
    const resetFocusButton = editorHost.createButton('恢复自动聚焦', async () => {
      const cameraCancelled = await queueComboCameraCommand('cancel-light-camera')
      if (!cameraCancelled) return
      delete combination.focusCamera
      refreshEditorPreview()
      renderPanel()
    })
    resetFocusButton.className = 'i3d-focus-reset'
    resetFocusButton.disabled = !combination.focusCamera
    focusSection.append(resetFocusButton)
  }
  const dissolveButton = editorHost.createButton('解散组合', () => {
    editorHost.text = ungroupLight(editorHost.draftProperties, combination) || combination.memberIds[0] || ''
    refreshEditorPreview()
    renderPanel()
  })
  dissolveButton.className = 'i3d-remove-light'
  createConfigSection('组合管理').append(dissolveButton)
  for (const control of editorHost.panelElement.querySelectorAll('input, select, button'))
    if (editorHost.isCameraCommandPending || (editorHost.isCameraEditing && !control.closest('.i3d-focus-settings')))
      control.disabled = true
}

function defaultValueOf(value: any, fallback: number) {
  return Number.isFinite(value) ? value : fallback
}

export function renderExtraControlsSection(deps: PanelSectionsDeps) {
  // 只解构本函数用到的子集（解构全集会被 no-unused-vars 判红）。
  const {
    editorHost,
    refreshEditorPreview,
    renderPanel,
    createConfigSection,
    createConfigRow,
    createSettingRow,
    createNumberRow,
    openLabelBatchApplyDialog,
  } = deps
  const createPickerRow = bindPickerRow(editorHost, createSettingRow)
  const labelListSectionElement = createConfigSection('环境标签列表', { collapsible: false }),
    labelListRowElement = createConfigRow(labelListSectionElement),
    floorLabelList = editorHost
      .getItemList()
      .filter((floorLabelProbe: any) => floorLabelProbe.floorId === editorHost.floorSelection),
    currentFloor = editorHost.sceneMetadata.floors.find(
      (labelFloor: any) => labelFloor.id === editorHost.floorSelection,
    )
  floorLabelList.some((existingLabelProbe: any) => existingLabelProbe.id === editorHost.text) ||
    (editorHost.text = floorLabelList[0]?.id || '')
  const addLabelButtonElement = editorHost.createButton('添加环境标签', () => {
    if (!currentFloor || !editorHost.isAccessAllowed) return
    const newLabelDraft = {
      id: randomUUID(),
      floorId: currentFloor.id,
      label: '环境标签',
      temperatureEntityId: '',
      humidityEntityId: '',
      ...temperatureHumidityFloorCenter(currentFloor),
      height: 1.8,
      size: DEFAULT_LABEL_SIZE,
      iconSize: DEFAULT_LABEL_ICON_SIZE,
      hitSize: 44,
    }
    editorHost.getItemList().push(newLabelDraft)
    editorHost.text = newLabelDraft.id
    renderPanel()
    refreshEditorPreview()
  })
  addLabelButtonElement.className = 'primary'
  addLabelButtonElement.disabled = !editorHost.isAccessAllowed
  labelListRowElement.append(addLabelButtonElement)
  // 其它类别（灯光 / 模型列表）的列表头都带配置进度；环境标签没有模型库，只数本层已配置条目。
  appendConfigListSummary(editorHost, labelListSectionElement)
  labelListSectionElement.append(
    editorHost.createElement('p', 'i3d-note', '环境标签是独立信息框，不绑定户型模型，不聚焦，不发送控制指令。'),
  )
  floorLabelList.length &&
    createPickerRow({
      rowContainer: labelListSectionElement,
      rowLabel: '当前环境标签',
      currentLabel: floorLabelList.find((labelOption: any) => labelOption.id === editorHost.text)?.label || '环境标签',
      onOpen: () => {
        const pickerGeneration = ++editorHost.pickerGeneration
        editorHost.pickerHandle?.close()
        const pickerHandle = openConfigurationPicker({
          document: editorHost.editorDialogElement.ownerDocument,
          title: '选择当前环境标签',
          kicker: 'CONFIGURED ITEMS',
          unit: '环境标签',
          selectedId: editorHost.text,
          emptyMessage: '当前楼层还没有环境标签。',
          sections: [
            {
              options: floorLabelList.map((labelOption: any) => ({
                id: labelOption.id,
                label: labelOption.label || '环境标签',
                icon: 'mdi:thermometer',
                wrapLabel: true,
                detail: '已配置 · 环境标签',
              })),
            },
          ],
          async onSelect(pickedLabelId: string) {
            if (
              editorHost.isDisposed ||
              !editorHost.isAccessAllowed ||
              pickerGeneration !== editorHost.pickerGeneration
            )
              throw new Error('该配置已变更，请重新选择。')
            pickerGeneration === editorHost.pickerGeneration &&
              ((editorHost.text = pickedLabelId), refreshEditorPreview(), renderPanel())
          },
          onClose() {
            editorHost.pickerHandle === pickerHandle && (editorHost.pickerHandle = null)
          },
        })
        editorHost.isDisposed || !editorHost.isAccessAllowed || pickerGeneration !== editorHost.pickerGeneration
          ? pickerHandle.close()
          : (editorHost.pickerHandle = pickerHandle)
      },
    })
  const selectedFloorLabel = floorLabelList.find((matchedLabel: any) => matchedLabel.id === editorHost.text)
  if (!selectedFloorLabel) {
    editorHost.panelElement.append(
      labelListSectionElement,
      editorHost.createElement('p', 'i3d-note', '当前楼层还没有环境标签，请点击“添加环境标签”。'),
    )
    return
  }
  const groupHiddenClickableCheckbox = createConfigSection('显示内容（含文字）'),
    groupButtonHiddenCheckbox = editorHost.createElement('input')
  groupButtonHiddenCheckbox.value = selectedFloorLabel.label ?? '环境标签'
  groupButtonHiddenCheckbox.maxLength = 120
  groupButtonHiddenCheckbox.addEventListener('change', () => {
    ;(selectedFloorLabel.label = groupButtonHiddenCheckbox.value.trim()), refreshEditorPreview()
  })
  createSettingRow(groupHiddenClickableCheckbox, '名称（留空隐藏）', groupButtonHiddenCheckbox)
  const showMetricNamesCheckboxElement = editorHost.createElement('input')
  showMetricNamesCheckboxElement.type = 'checkbox'
  showMetricNamesCheckboxElement.checked = selectedFloorLabel.showMetricNames !== false
  showMetricNamesCheckboxElement.addEventListener('change', () => {
    ;(selectedFloorLabel.showMetricNames = showMetricNamesCheckboxElement.checked), refreshEditorPreview()
  })
  createSettingRow(groupHiddenClickableCheckbox, '显示指标名称', showMetricNamesCheckboxElement)
  groupHiddenClickableCheckbox.append(editorHost.createElement('p', 'i3d-note', '关闭后只显示图标、数值和单位。'))
  const renderEntityBindingRow = ({ key: entityFieldKey, label: entityFieldLabel }: any) => {
    const entityIdFieldName = entityFieldKey + 'EntityId',
      groupSizeDetailsElement = editorHost.createButton(
        // 按钮只印实体名：`sensor.xxx_battery` 对用户没有语义，解析不到就给占位文案。
        catalogEntityLabel(editorHost, selectedFloorLabel[entityIdFieldName]) ||
          (selectedFloorLabel[entityIdFieldName] ? '已绑定实体' : '选择' + entityFieldLabel + '实体'),
        async () => {
          const groupSizeGridElement = ++editorHost.pickerGeneration
          editorHost.errorMessageElement.textContent = ''
          try {
            if (!editorHost.pickers?.entity) throw new Error('实体选择器尚未准备好，请刷新页面。')
            editorHost.pickerHandle?.close?.()
            const humidityPicker = await editorHost.pickers.entity({
              trigger: groupSizeDetailsElement,
              current: selectedFloorLabel[entityIdFieldName] || '',
              deviceKind: 'temperature-humidity',
              domain: entityFieldKey,
              title: '选择' + entityFieldLabel + '实体',
              onSelect(pickedEntityId: any) {
                editorHost.isDisposed ||
                  !editorHost.isAccessAllowed ||
                  groupSizeGridElement !== editorHost.pickerGeneration ||
                  !editorHost.getItemList().includes(selectedFloorLabel) ||
                  ((selectedFloorLabel[entityIdFieldName] = pickedEntityId || ''),
                  refreshEditorPreview(),
                  renderPanel())
              },
            })
            editorHost.isDisposed || !editorHost.isAccessAllowed || groupSizeGridElement !== editorHost.pickerGeneration
              ? humidityPicker?.close()
              : (editorHost.pickerHandle = humidityPicker)
          } catch (pickedGroupIconSizeValue: any) {
            editorHost.isDisposed || (editorHost.errorMessageElement.textContent = pickedGroupIconSizeValue.message)
          }
        },
      )
    groupSizeDetailsElement.className = 'i3d-picker-button'
    createSettingRow(groupHiddenClickableCheckbox, entityFieldLabel + '实体', groupSizeDetailsElement)
  }
  renderEntityBindingRow(ENVIRONMENT_BATTERY)
  groupHiddenClickableCheckbox.append(
    editorHost.createElement('p', 'i3d-note', '电量显示在名称右侧；传感器均可选，未绑定的项目不显示。'),
  )
  for (const pickedGroupHitSizeValue of ENVIRONMENT_METRICS) renderEntityBindingRow(pickedGroupHitSizeValue)
  const labelPositionSectionElement = createConfigSection('位置与大小'),
    groupPositionGridElement = editorHost.createElement('div', 'i3d-coordinate-grid')
  labelPositionSectionElement.append(groupPositionGridElement)
  for (const [coordinateKey, coordinateLabel, coordinateMin, coordinateMax, coordinateStep] of [
    ['x', '位置 X', -1000000, 1000000, 1],
    ['y', '位置 Y', -1000000, 1000000, 1],
  ])
    createNumberRow(
      groupPositionGridElement,
      coordinateLabel,
      selectedFloorLabel[coordinateKey] ?? 0,
      coordinateMin,
      coordinateMax,
      coordinateStep,
      (pickedGroupCoordinateValue: any) => {
        selectedFloorLabel[coordinateKey] = pickedGroupCoordinateValue
        refreshEditorPreview()
      },
    )
  groupPositionGridElement.classList.add('i3d-height-grid')
  markerHeightControls(selectedFloorLabel, {
    model: false,
    anchor: 1.8,
    choose: (title, options, value, onChange) => {
      const row = editorHost.createElement('label', 'i3d-select-row')
      row.append(title)
      const select = editorHost.createElement('select')
      for (const [optionValue, optionLabel] of options) {
        const option = editorHost.createElement('option', '', optionLabel)
        option.value = optionValue
        select.append(option)
      }
      select.value = value
      select.addEventListener('change', () => onChange(select.value))
      row.append(select)
      groupPositionGridElement.append(row)
    },
    number: (title, value, min, max, onChange) =>
      createNumberRow(groupPositionGridElement, title, value, min, max, 0.1, (next: any) => {
        onChange(next)
        refreshEditorPreview()
      }),
    refresh: () => {
      refreshEditorPreview()
      renderPanel()
    },
  })
  renderAirPurifierBindingSection(deps, labelPositionSectionElement, selectedFloorLabel, {
    width: 'size',
    font: 'iconSize',
    opacity: 'opacity',
  })
  const labelBatchSectionElement = editorHost.createElement('section', 'navigation-batch-section i3d-light-batch'),
    labelBatchHeadingElement = editorHost.createElement('h4'),
    targetCountElement = editorHost.createElement('span'),
    renderEntityList = () =>
      editorHost
        .getItemList()
        .filter(
          (sameFloorLabelProbe: any) =>
            sameFloorLabelProbe !== selectedFloorLabel && sameFloorLabelProbe.floorId === selectedFloorLabel.floorId,
        )
  labelBatchHeadingElement.append(editorHost.createElement('span', '', '环境标签设置一键应用'), targetCountElement)
  const applyToLabelGroupButton = editorHost.createButton('一键应用到其他环境标签', () =>
    openLabelBatchApplyDialog(selectedFloorLabel),
  )
  targetCountElement.textContent = renderEntityList().length + ' 个同层目标'
  labelBatchSectionElement.append(labelBatchHeadingElement, applyToLabelGroupButton)
  const manageSectionElement = createConfigSection('绑定管理', { collapsible: false, hideTitle: true })
  // 「绑定管理」删除按钮走统一破坏性按钮规范（实心红 + 白字）。
  const removeEnvironmentLabelButton = editorHost.createButton('删除此环境标签', () => {
    editorHost.setItemList(
      editorHost.getItemList().filter((otherLabelProbe: any) => otherLabelProbe.id !== selectedFloorLabel.id),
    )
    editorHost.text = ''
    refreshEditorPreview()
    renderPanel()
  })
  removeEnvironmentLabelButton.className = 'i3d-remove-light'
  manageSectionElement.append(removeEnvironmentLabelButton)
  editorHost.panelElement.append(
    labelListSectionElement,
    groupHiddenClickableCheckbox,
    labelPositionSectionElement,
    labelBatchSectionElement,
    manageSectionElement,
  )
}

export function renderAirPurifierBindingSection(
  deps: PanelSectionsDeps,
  sizeFieldContainer: any,
  sizeFieldTarget: any,
  sizeFieldOptions: any,
) {
  // 只解构本函数用到的子集（解构全集会被 no-unused-vars 判红）。
  const { editorHost, refreshEditorPreview, createConfigRow, createSelectRow, createNumberRow } = deps
  const sizeFieldRowElement = createConfigRow(sizeFieldContainer)
  for (const [labelSizeFieldKey, labelSizeFieldLabel, labelSizeDefaultValue, labelSizeMin, labelSizeMax] of [
    [sizeFieldOptions.width, '信息框宽度（px）', DEFAULT_LABEL_SIZE, MIN_LABEL_SIZE, MAX_LABEL_SIZE],
    [sizeFieldOptions.font, '文字大小（px）', DEFAULT_LABEL_ICON_SIZE, MIN_LABEL_ICON_SIZE, MAX_LABEL_ICON_SIZE],
  ])
    createNumberRow(
      sizeFieldRowElement,
      labelSizeFieldLabel,
      sizeFieldTarget[labelSizeFieldKey] ?? labelSizeDefaultValue,
      labelSizeMin,
      labelSizeMax,
      'any',
      (nextSizeFieldValue: any) => {
        sizeFieldTarget[labelSizeFieldKey] = nextSizeFieldValue
        refreshEditorPreview()
      },
      'number',
      editorHost.isTemperatureHumidityMode,
    )
  const layoutRowElement = editorHost.isTemperatureHumidityMode ? createConfigRow(sizeFieldContainer) : null
  layoutRowElement &&
    createSelectRow(
      layoutRowElement,
      '排列方式',
      [
        ['0', '自动'],
        ...[1, 2, 3, 4].map((columnCountProbe) => [String(columnCountProbe), '每行 ' + columnCountProbe + ' 项']),
      ],
      String(sizeFieldTarget.columns ?? 0),
      (pickedColumnCount: any) => {
        sizeFieldTarget.columns = Number(pickedColumnCount)
        refreshEditorPreview()
      },
    )
  const opacityControlElement = appendBackgroundOpacityControl(
    sizeFieldContainer,
    sizeFieldTarget,
    sizeFieldOptions.opacity,
    refreshEditorPreview,
  )
  layoutRowElement &&
    (layoutRowElement.append(opacityControlElement.parentElement),
    sizeFieldContainer.append(
      editorHost.createElement('p', 'i3d-note', '自动随宽度排列；固定每行项数时，窄框内容会自动换行适配。'),
    ))
}

export function renderVacuumShortcutPanel(deps: PanelSectionsDeps) {
  // 只解构本函数用到的子集（解构全集会被 no-unused-vars 判红）。
  const {
    editorHost,
    editorSession,
    refreshBatchButtonsCell,
    refreshEditorPreview,
    renderPanel,
    createConfigSection,
    createConfigRow,
    createSettingRow,
    createSelectRow,
    createNumberRow,
    createSizeRow,
    syncLinkedIconSize,
    switchEditorKind,
    openAddDialog,
    openCurtainGroupBatchApplyDialog,
  } = deps
  const scopeSectionElement = createConfigRow(createConfigSection('配置范围', { collapsible: false }))
  if (
    (createSelectRow(
      scopeSectionElement,
      '配置内容',
      [
        ['vacuum', '设备与地图'],
        ['vacuum-shortcut', '快捷指令'],
      ],
      editorHost.deviceKind,
      (pickedScopeKey: any) => {
        pickedScopeKey !== editorHost.deviceKind && switchEditorKind(pickedScopeKey)
      },
    ),
    !editorHost.sceneMetadata)
  )
    return
  const vacuumModels = editorHost.draftProperties.devices?.vacuums || []
  if (!vacuumModels.length) {
    editorHost.panelElement.append(
      editorHost.createElement('p', 'i3d-note', '当前楼层尚未配置扫地机，请先在设备与地图中添加并绑定。'),
    )
    return
  }
  createSelectRow(
    scopeSectionElement,
    '所属扫地机',
    vacuumModels.map((vacuumModelOption: any) => [
      vacuumModelOption.id,
      vacuumModelOption.label || vacuumModelOption.deviceName || '扫地机',
    ]),
    editorHost.vacuumId,
    (pickedVacuumId: any) => {
      editorHost.vacuumId = pickedVacuumId
      editorHost.text = ''
      editorSession.baselineItemsById.clear()
      renderPanel()
      refreshEditorPreview()
    },
  )
  const shortcutSectionElement = createConfigSection('快捷按钮', { collapsible: false })
  shortcutSectionElement.className += ' i3d-compact-list'
  const shortcutHeaderRowElement = editorHost.createElement('div', 'i3d-config-list-row'),
    addShortcutButton = editorHost.createButton('添加快捷指令', openAddDialog)
  shortcutHeaderRowElement.append(addShortcutButton)
  shortcutSectionElement.append(shortcutHeaderRowElement)
  // 快捷指令没有模型库：列表头上只数「本层已配置」（与灯光列表同一套进度行）。
  appendConfigListSummary(editorHost, shortcutSectionElement)
  if (
    (editorHost.getItemList().some((existingShortcutProbe: any) => existingShortcutProbe.id === editorHost.text) ||
      (editorHost.text = editorHost.getItemList()[0]?.id || ''),
    !editorHost.text)
  ) {
    editorHost.panelElement.append(
      editorHost.createElement('p', 'i3d-note', '添加按钮后，选择全部实体中的清扫指令，在户型中拖动按钮放置。'),
    )
    return
  }
  createSelectRow(
    shortcutHeaderRowElement,
    '当前按钮',
    editorHost.getItemList().map((shortcutOptionItem: any) => [shortcutOptionItem.id, shortcutOptionItem.label]),
    editorHost.text,
    (pickedShortcutId: any) => {
      editorHost.text = pickedShortcutId
      editorHost.pickerGeneration++
      editorHost.pickerHandle?.close()
      renderPanel()
      refreshEditorPreview()
    },
  )
  const selectedShortcut = editorHost
      .getItemList()
      .find((matchedShortcut: any) => matchedShortcut.id === editorHost.text),
    removeShortcutButton = editorHost.createButton('删除此快捷按钮', () => {
      editorHost.pickerGeneration++
      editorHost.pickerHandle?.close()
      editorHost.setItemList(
        editorHost.getItemList().filter((removedShortcutProbe: any) => removedShortcutProbe !== selectedShortcut),
      )
      editorHost.text = ''
      renderPanel()
      refreshEditorPreview()
    })
  removeShortcutButton.className = 'i3d-remove-light'
  const bindingSectionElement = createConfigRow(createConfigSection('基础绑定')),
    shortcutNameInput = editorHost.createElement('input')
  shortcutNameInput.value = selectedShortcut.label
  shortcutNameInput.maxLength = 128
  shortcutNameInput.onchange = () => {
    ;(selectedShortcut.label = shortcutNameInput.value.trim() || '房间清扫'), renderPanel(), refreshEditorPreview()
  }
  createSettingRow(bindingSectionElement, '名称', shortcutNameInput)
  const openShortcutPicker = (pickerName: any, shortcutPickerTrigger: any) => {
      const shortcutPickerGeneration = ++editorHost.pickerGeneration
      Promise.resolve(
        editorHost.pickers[pickerName]({
          trigger: shortcutPickerTrigger,
          deviceKind: 'vacuum-room',
          current: pickerName === 'icon' ? selectedShortcut.icon : selectedShortcut.entityId,
          onSelect(pickedShortcutValue: any) {
            editorHost.isDisposed ||
              !editorHost.isAccessAllowed ||
              shortcutPickerGeneration !== editorHost.pickerGeneration ||
              !editorHost.getItemList().includes(selectedShortcut) ||
              (pickerName === 'icon'
                ? (selectedShortcut.icon = pickedShortcutValue)
                : (selectedShortcut.entityId = pickedShortcutValue),
              renderPanel(),
              refreshEditorPreview())
          },
        }),
      )
        .then((shortcutPickerHandle) => {
          editorHost.isDisposed || shortcutPickerGeneration !== editorHost.pickerGeneration
            ? shortcutPickerHandle?.close()
            : (editorHost.pickerHandle = shortcutPickerHandle)
        })
        .catch((shortcutPickerError) => {
          editorHost.errorMessageElement.textContent = shortcutPickerError.message
        })
    },
    entityPickerButton = editorHost.createButton(
      catalogEntityLabel(editorHost, selectedShortcut.entityId) ||
        (selectedShortcut.entityId ? '已绑定实体' : '选择实体（全部）'),
      () => openShortcutPicker('entity', entityPickerButton),
    )
  entityPickerButton.className = 'i3d-picker-button'
  entityPickerButton.title = selectedShortcut.entityId || ''
  createSettingRow(bindingSectionElement, '指令实体', entityPickerButton)
  const shortcutAppearanceSectionElement = createConfigSection('按钮外观'),
    shortcutAppearanceRowElement = createConfigRow(shortcutAppearanceSectionElement),
    iconPickerButton = editorHost.createButton('', () => openShortcutPicker('icon', iconPickerButton))
  iconPickerButton.className = 'i3d-picker-button i3d-icon-picker-button'
  const iconPreviewElement = editorHost.createElement('i')
  iconPreviewElement.style.maskImage =
    "url('/api/v1/icons/asset/" + (selectedShortcut.icon || editorHost.defaultIcon).slice(4) + ".svg')"
  iconPreviewElement.style.webkitMaskImage = iconPreviewElement.style.maskImage
  iconPickerButton.append(
    iconPreviewElement,
    editorHost.createElement('span', '', selectedShortcut.icon || editorHost.defaultIcon),
  )
  createSettingRow(shortcutAppearanceRowElement, '图标', iconPickerButton)
  const shortcutVisibilityRowElement = editorHost.createElement(
    'div',
    'i3d-button-visibility-row i3d-shortcut-visibility',
  )
  shortcutAppearanceSectionElement.append(shortcutVisibilityRowElement)
  for (const [visibilityPropertyKey, visibilityToggleLabel] of [
    ['hiddenClickable', '隐藏（可点击）'],
    ['buttonHidden', '隐藏（不可点击）'],
  ]) {
    const shortcutVisibilityCheckboxElement = editorHost.createElement('input')
    shortcutVisibilityCheckboxElement.type = 'checkbox'
    shortcutVisibilityCheckboxElement.checked = selectedShortcut[visibilityPropertyKey] === true
    shortcutVisibilityCheckboxElement.onchange = () => {
      ;(selectedShortcut[visibilityPropertyKey] = shortcutVisibilityCheckboxElement.checked),
        shortcutVisibilityCheckboxElement.checked &&
          (selectedShortcut[visibilityPropertyKey === 'buttonHidden' ? 'hiddenClickable' : 'buttonHidden'] = false),
        renderPanel(),
        refreshEditorPreview()
    }
    createSettingRow(shortcutVisibilityRowElement, visibilityToggleLabel, shortcutVisibilityCheckboxElement)
  }
  for (const [hiddenPropertyKey, hiddenToggleLabel] of [
    ['iconHidden', '隐藏图标'],
    ['labelHidden', '隐藏名称'],
  ]) {
    const hiddenCheckboxElement = editorHost.createElement('input')
    hiddenCheckboxElement.type = 'checkbox'
    hiddenCheckboxElement.checked = selectedShortcut[hiddenPropertyKey] === true
    hiddenCheckboxElement.onchange = () => {
      ;(selectedShortcut[hiddenPropertyKey] = hiddenCheckboxElement.checked), refreshEditorPreview()
    }
    createSettingRow(shortcutVisibilityRowElement, hiddenToggleLabel, hiddenCheckboxElement)
  }
  const shortcutSizeGridElement = editorHost.createElement(
      'div',
      'i3d-coordinate-grid i3d-size-grid i3d-shortcut-size-grid',
    ),
    shortcutAdvancedDetailsElement = editorHost.createElement('details')
  shortcutAdvancedDetailsElement.append(
    editorHost.createElement('summary', '', '更多尺寸设置'),
    shortcutSizeGridElement,
  )
  shortcutAppearanceSectionElement.append(shortcutAdvancedDetailsElement)
  for (const [sizePropertyKey, sizeSettingLabel, shortcutSizeDefaultValue] of [
    ['size', '按钮大小（px）', DEFAULT_BUTTON_SIZE],
    ['fontSize', '文字大小（px）', 12],
    ['hitSize', '触控范围（px）', DEFAULT_BUTTON_SIZE],
  ]) {
    createSizeRow(
      sizePropertyKey === 'size' ? shortcutAppearanceRowElement : shortcutSizeGridElement,
      sizeSettingLabel,
      () => selectedShortcut[sizePropertyKey] || shortcutSizeDefaultValue,
      (updatedShortcutSize: any) => {
        selectedShortcut[sizePropertyKey] = updatedShortcutSize
        sizePropertyKey === 'size' && syncLinkedIconSize(selectedShortcut, updatedShortcutSize)
        refreshEditorPreview()
      },
    )
  }
  const shortcutPositionSectionElement = createConfigSection('按钮位置'),
    shortcutPositionGridElement = editorHost.createElement('div', 'i3d-coordinate-grid')
  shortcutPositionSectionElement.append(shortcutPositionGridElement)
  for (const positionAxis of ['x', 'y'])
    createNumberRow(
      shortcutPositionGridElement,
      '位置 ' + positionAxis.toUpperCase(),
      selectedShortcut[positionAxis],
      -1000000,
      1000000,
      1,
      (updatedShortcutPosition: any) => {
        selectedShortcut[positionAxis] = updatedShortcutPosition
        refreshEditorPreview()
      },
    )
  shortcutPositionGridElement.classList.add('i3d-height-grid')
  markerHeightControls(selectedShortcut, {
    model: false,
    anchor: 0.08,
    choose: (title, options, value, onChange) => {
      const row = editorHost.createElement('label', 'i3d-select-row')
      row.append(title)
      const select = editorHost.createElement('select')
      for (const [optionValue, optionLabel] of options) {
        const option = editorHost.createElement('option', '', optionLabel)
        option.value = optionValue
        select.append(option)
      }
      select.value = value
      select.addEventListener('change', () => onChange(select.value))
      row.append(select)
      shortcutPositionGridElement.append(row)
    },
    number: (title, value, min, max, onChange) =>
      createNumberRow(shortcutPositionGridElement, title, value, min, max, 0.1, (next: any) => {
        onChange(next)
        refreshEditorPreview()
      }),
    refresh: () => {
      refreshEditorPreview()
      renderPanel()
    },
  })
  shortcutPositionSectionElement.append(
    editorHost.createElement(
      'p',
      'i3d-note',
      '拖动按钮调整位置，拖动空白处旋转户型。点击只执行绑定指令，不弹窗、不聚焦。',
    ),
  )
  const shortcutBatchSectionElement = editorHost.createElement('section', 'navigation-batch-section i3d-light-batch'),
    shortcutBatchApplyButton = editorHost.createButton('一键应用到其他快捷按钮', () =>
      openCurtainGroupBatchApplyDialog(selectedShortcut),
    )
  shortcutBatchSectionElement.append(
    editorHost.createElement('h4', '', editorHost.deviceKind === 'smallcar' ? '卡片设置一键应用' : '图标设置一键应用'),
    shortcutBatchApplyButton,
  )
  editorHost.panelElement.append(shortcutBatchSectionElement)
  refreshBatchButtonsCell.current = () => {
    shortcutBatchApplyButton.disabled = !editorHost.isAccessAllowed
  }
  refreshBatchButtonsCell.current()
  createConfigSection('绑定管理', { collapsible: false, hideTitle: true }).append(removeShortcutButton)
}
