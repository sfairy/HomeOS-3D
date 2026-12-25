/** 面板总装切片：列表头部辅助 —— 「当前设备/按钮」选择器与「灯光列表」标题行（依赖按参数注入，不引 `panel-assembly` 本体）。 */

import { openConfigurationPicker } from '../configuration-picker'
import { configurationProgress } from '../configuration-progress'
import { curtainGroupEntryId } from '../../devices/cover/cover'
import { appendConfigListSummary } from '../config-list-summary'
import type { PickerChoiceRecord } from './panel-assembly-context'
import { filterClimateModels } from '../climate-kind'

export type { PickerChoiceRecord }
export { appendConfigListSummary }

/** 列表头「当前设备 / 当前按钮」选择器（上游 `v516`）：列出本层已配置条目并标出模型是否还在。 */
export function openCurrentItemPicker(options: {
  editorHost: any
  floorItems: any[]
  isLightEditor: boolean
  lightCombinationList: any[]
  onPicked: (pickedItemId: string) => void
}): void {
  const { editorHost, floorItems, isLightEditor, lightCombinationList, onPicked } = options
  const optionsDocument: Document = editorHost.editorDialogElement.ownerDocument,
    currentItemId = editorHost.describeGroupFieldValue(),
    currentFloorRecord = (editorHost.sceneMetadata.floors as ReadonlyArray<Record<string, unknown>>).find(
      (floorProbe) => floorProbe.id === editorHost.floorSelection,
    ),
    floorModelRecords = filterClimateModels(
      (currentFloorRecord
        ? (editorHost.usesModelBinding ? currentFloorRecord[editorHost.collectionKey] : currentFloorRecord.groups) || []
        : []) as ReadonlyArray<PickerChoiceRecord>,
      editorHost.deviceKind,
    ),
    pickerGeneration = ++editorHost.pickerGeneration
  editorHost.pickerHandle?.close()
  const pickerHandle = openConfigurationPicker({
    document: optionsDocument,
    title: '选择' + (editorHost.isDeviceKind ? '当前设备' : '当前' + editorHost.kindLabel + '按钮'),
    kicker: 'CONFIGURED ITEMS',
    unit: editorHost.kindLabel,
    // 上游三条 picker 共用同一句说明：楼层 + 该模式的操作提示 + 保存动作。
    description:
      '当前楼层：' +
      (String(currentFloorRecord?.name ?? '').trim() || '未知楼层') +
      '。选择已配置项继续编辑。最后点击“保存配置”应用修改。',
    selectedId: currentItemId,
    summary: configurationProgress({ requiresModel: false, bindings: floorItems }),
    emptyMessage: '当前楼层还没有配置对象。',
    sections: [
      {
        options: (floorItems as ReadonlyArray<PickerChoiceRecord>).map((itemOptionEntry) => {
          const isCurtainGroupOption =
              editorHost.isCoverMode &&
              (editorHost.getCurtainGroupList() as ReadonlyArray<PickerChoiceRecord>).some(
                (groupProbe) => curtainGroupEntryId(groupProbe) === itemOptionEntry.id,
              ),
            isLightCombinationOption =
              isLightEditor &&
              lightCombinationList.some((combinationProbe: any) => combinationProbe.id === itemOptionEntry.id),
            hasModel = floorModelRecords.some((modelProbe) => modelProbe.id === itemOptionEntry.modelId)
          return {
            id: String(itemOptionEntry.id),
            label: itemOptionEntry.label || editorHost.kindLabel,
            icon: itemOptionEntry.icon || editorHost.defaultIcon,
            wrapLabel: true,
            state:
              isCurtainGroupOption || isLightCombinationOption || !editorHost.usesModelBinding || hasModel
                ? ('configured' as const)
                : ('missing' as const),
            detail: isCurtainGroupOption
              ? '已配置 · 双层窗帘组合'
              : isLightCombinationOption
                ? '已配置 · 灯光组合'
                : editorHost.isTemperatureHumidityMode
                  ? '已配置 · 环境标签'
                  : !editorHost.usesModelBinding || hasModel
                    ? '已配置 · ' +
                      editorHost.describeItem(
                        floorModelRecords.find((modelProbe) => modelProbe.id === itemOptionEntry.modelId) ||
                          itemOptionEntry,
                      )
                    : editorHost.kindLabel +
                      (editorHost.usesModelBinding ? '缺失 · 可重新关联或删除' : '缺失 · 可删除此配置'),
          }
        }),
      },
    ],
    async onSelect(pickedItemId: string) {
      if (editorHost.isDisposed || !editorHost.isAccessAllowed || pickerGeneration !== editorHost.pickerGeneration)
        throw new Error('该配置已变更，请重新选择。')
      onPicked(pickedItemId)
    },
    onClose() {
      editorHost.pickerHandle === pickerHandle && (editorHost.pickerHandle = null)
    },
  })
  editorHost.isDisposed || !editorHost.isAccessAllowed || pickerGeneration !== editorHost.pickerGeneration
    ? pickerHandle.close()
    : (editorHost.pickerHandle = pickerHandle)
}

/** 建「模型列表 / 灯光列表」标题行：`{ container, headingElement, actionsElement }`（含进度摘要）。 */
export function createItemListHeading(
  editorHost: any,
  options: {
    createConfigSection: (sectionTitle: any, sectionOptions?: { collapsible?: boolean; hideTitle?: boolean }) => any
    listAddableModels: () => any[]
    openAddDialog: (addDialogTriggerEvent?: any) => any
    isLightEditor: boolean
  },
): { container: HTMLElement; headingElement: HTMLElement; actionsElement: HTMLElement | null; addableModels: any[] } {
  const container = options.createConfigSection(editorHost.usesModelBinding ? '模型列表' : '灯光列表', {
    collapsible: false,
  })
  container.className += ' i3d-compact-list'
  const headingElement = editorHost.createElement('div', 'i3d-light-heading'),
    addItemButton = options.listAddableModels(),
    addEntryButton = editorHost.createButton('添加' + editorHost.kindLabel, options.openAddDialog)
  addEntryButton.disabled = !addItemButton.length
  headingElement.className = 'i3d-config-list-row'
  const actionsElement =
    editorHost.deviceKind === 'light' ? editorHost.createElement('div', 'i3d-light-list-actions') : null
  container.append(headingElement)
  actionsElement && (container.classList.add('i3d-light-list'), container.append(actionsElement))
  ;(actionsElement || headingElement).append(addEntryButton)
  // 灯光列表顶部常驻「灯组 N · 已配置 X · 未配置 Y」进度，并在本层还没有灯组时给出建组指引；同一段口径也覆盖模型列表 / 环境标签 / 快捷指令（见 config-list-summary）。
  appendConfigListSummary(editorHost, container)
  return { container, headingElement, actionsElement, addableModels: addItemButton }
}
