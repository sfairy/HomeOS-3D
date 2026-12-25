/** 配置编辑器面板总装（`renderPanel`）：按当前设备种类拼装条件区 / 快捷区 / 绑定管理 / 批量应用等分区，并就地重建「一键应用」按钮刷新器。可变依赖 `refreshBatchButtons` 经 cell 注入以回写宿主 `let`。 */

import { DEFAULT_BUTTON_SIZE } from '@/studio/bridge/presets'
import { markerHeightControls } from '@/studio/runtime/core/marker-input'
import { mediaDeviceProfile } from '@/studio/bridge/presets'
import { catalogEntityLabel } from './catalog-entity-label'
import { resolveDeviceCategoryProfile } from './device-category-choices'
import {
  appendStatusOrGameMainSection,
  autoPickGameMainEntity,
  createExtraSourcesSection,
  modelListHint,
  openGameMainEntityPicker,
  renderCarOpeningSection,
  renderCarPresenceBlock,
  renderVehicleStateMapping,
  renderWindowOpenerSection,
  renderDoorOpenerSection,
} from './sections'
import { ENVIRONMENT_CATEGORY_LABELS, bindPickerRow, openDeviceCategoryPicker } from './picker-row'
import { filterClimateModels } from '../climate-kind'
import { openConfigurationPicker, type ConfigurationChoice } from '../configuration-picker'
import { configurationProgress } from '../configuration-progress'
import { appendLightLongPressSettings } from './light-long-press-section'
import { appendFloorHeatingSection, pruneFloorHeating } from './floor-heating-section'
import { appendBackgroundOpacityControl } from '../../core/label-appearance'
import { bathEffectEditor } from '../../devices/bath-heater/bath-heater-editor'
import { carClickAction, standardCarBindings } from '../../devices/vehicle/vehicle'
import { curtainGroupCandidates, curtainGroupEntryId } from '../../devices/cover/cover'
import { deviceEntityCatalog } from '../device-entity-config'
import { purifierDeviceChanged } from '../../devices/climate/climate-extras'
import { fanSourceAllowed } from '../../devices/fan/fan'
import { normalizeInteraction3dLightingMode } from '@/studio/bridge/definition'
import { createStandardLightEffectsEditor } from '../light-effects-editor'
import { createFocusSection } from './focus-section'
import { openInteraction3dRangeEditor } from '../range-dialog'
import { openVacuumMapEditor } from '../../devices/vacuum/vacuum'
import { purifierState } from '../../devices/purifier/purifier-state'
import { lightState } from '../../devices/light/light'
import { deviceMistState, isDeviceMistSource } from '../../environment/device-mist'
import { rangehoodState } from '../../environment/rangehood-state'
import {
  vacuumMapAvailable,
  vacuumMapAttributes,
  vacuumMapCapability,
  vacuumMapIdentity,
} from '../../devices/vacuum/vacuum'
import { roborockFloorAmbiguous } from '../../devices/vacuum/vacuum-position'
import { changePopupPrimary, replacePrimaryExtras } from '@/studio/shared/extra-sources'
import { shellConfirm } from '@/studio/platform/shell-chrome'
import { genericDeviceProfile } from '../../devices/device/device'
import { bindSolarSource, solarOptions, suggestedSolarSource } from '../../devices/solar/solar-binding'
import { solarOutput } from '../../devices/solar/solar-output'
import type { PanelAssemblyDeps, PickerChoiceRecord } from './panel-assembly-context'
import {
  appendPopupPositionSection,
  effectsCatalogEntry,
  hostDocumentOf,
  itemPickerCurrentValue,
  itemPickerDeviceKind,
  mediaClickActionOptions,
  placePopupPositionSectionAboveFocus,
  readBoundEntityState,
} from './panel-assembly-shared'
import { createItemListHeading, openCurrentItemPicker } from './panel-assembly-list-header'
import { renderHeatingBoilerPanel } from './panel-assembly-boiler-panel'
import { appendNasMetricChooser } from './panel-assembly-nas-section'
import { appendDeviceScreenImageSection } from './panel-assembly-screen-image'
import { appendCarStatusSection } from './panel-assembly-car-section'
import { appendFanControlSection } from './panel-assembly-fan-section'

export function renderPanelImpl(deps: PanelAssemblyDeps) {
  // 切片内 24 处递归自调用 `renderPanel()`：复用同一 deps，调用方不必重复装配句柄。
  const renderPanel = () => renderPanelImpl(deps)
  // 解构成本地名；正文唯一改动是 refreshBatchButtons 的 3 处赋值 + 2 处读取改走可变单元。
  const {
    editorHost,
    refreshBatchButtonsCell,
    refreshEditorPreview,
    createConfigSection,
    createSelectRow,
    createSettingRow,
    closeAddDialog: _closeAddDialog,
    createConfigRow,
    createNumberRow,
    switchEditorKind,
    createSizeRow,
    openCurtainGroupBatchApplyDialog,
    listChangedFields,
    renderVacuumShortcutPanel,
    renderExtraControlsSection,
    buildRuntimeProperties,
    listAddableModels,
    openAddDialog,
    renderCurtainGroupSection,
    renderLightCombinationSection,
    // NAS 指标选择改用内联折叠面板，弹窗句柄保留但此处不再使用。
    openMetricsDialog: _openMetricsDialog,
    renderAirPurifierBindingSection,
    openCurtainGroupDialog,
    openLightCombinationDialog,
    syncLinkedIconSize,
    renderStatusRuleSection,
    saveButtonElement,
  } = deps
  // 列表型下拉统一走弹窗选择器（上游 `v516`）；短枚举继续用 `createSelectRow`。
  const createPickerRow = bindPickerRow(editorHost, createSettingRow)
  /** 设备类别 / 环境类别选择器（上游 `v386`）；进度与分组在 `picker-row` 里统一算。 */
  function openCategoryPicker(environmentCategory: boolean) {
    openDeviceCategoryPicker(editorHost, {
      environmentCategory,
      onPicked: (pickedDeviceCategory: string) => switchEditorKind(pickedDeviceCategory),
    })
  }
  editorHost.refreshEffectSettings = () => {}
  editorHost.bathEffectEditorHandle = () => {}
  editorHost.redrawBathEffects = () => {}
  editorHost.refreshAirflowStatus = () => {}
  editorHost.renderAirflowSection = () => {}
  editorHost.redrawDeviceMistSection = () => {}
  editorHost.redrawRangehoodSection = () => {}
  editorHost.redrawSolarSection = () => {}
  editorHost.refreshVacuumMapStatus = () => {}
  refreshBatchButtonsCell.current = () => {}
  editorHost.panelElement.replaceChildren()
  let currentContainer = editorHost.panelElement
  if (editorHost.isVacuumShortcutMode) {
    renderVacuumShortcutPanel()
    return
  }
  if (editorHost.sceneMetadata) {
    if (
      ((currentContainer = createConfigRow(createConfigSection('配置范围', { collapsible: false }))),
      createSelectRow(
        currentContainer,
        '配置楼层',
        editorHost.sceneMetadata.floors.map((floorOptionEntry: any) => [floorOptionEntry.id, floorOptionEntry.name]),
        editorHost.floorSelection,
        (pickedFloorId: any) => {
          editorHost.pickerGeneration++
          editorHost.pickerHandle?.close()
          editorHost.floorSelection = pickedFloorId
          renderPanel()
          refreshEditorPreview()
        },
      ),
      editorHost.isDeviceKind &&
        createPickerRow({
          rowContainer: currentContainer,
          rowLabel: '设备类别',
          currentLabel: resolveDeviceCategoryProfile(editorHost.deviceKind).label,
          onOpen: () => openCategoryPicker(false),
        }),
      editorHost.includes &&
        createPickerRow({
          rowContainer: currentContainer,
          rowLabel: '环境类别',
          currentLabel:
            ENVIRONMENT_CATEGORY_LABELS.find(([environmentKind]) => environmentKind === editorHost.deviceKind)?.[1] ||
            '',
          onOpen: () => openCategoryPicker(true),
        }),
      editorHost.isVacuumMode &&
        createSelectRow(
          currentContainer,
          '配置内容',
          [
            ['vacuum', '设备与地图'],
            ['vacuum-shortcut', '快捷指令'],
          ],
          editorHost.deviceKind,
          (pickedVacuumCategory: any) => {
            pickedVacuumCategory !== editorHost.deviceKind && switchEditorKind(pickedVacuumCategory)
          },
        ),
      editorHost.isTemperatureHumidityMode)
    ) {
      renderExtraControlsSection()
      editorHost.text && appendPopupPositionSection(deps, editorHost.text)
      editorHost.panelElement.append(editorHost.errorMessageElement)
      saveButtonElement.disabled = editorHost.isSaving || !editorHost.isAccessAllowed
      return
    }
    if (editorHost.deviceKind === 'heating-boiler')
      return renderHeatingBoilerPanel(deps, saveButtonElement, renderPanel)
    if (
      !editorHost.usesModelBinding &&
      normalizeInteraction3dLightingMode(
        editorHost.draftProperties.lightingMode,
        editorHost.draftProperties.lightingModeVersion,
      ) === 'region'
    ) {
      const rangeSectionElement = createConfigSection('照射范围'),
        rangeEditorButton = editorHost.createButton('编辑照射范围', async () => {
          if (!editorHost.isRangeEditorOpen) {
            editorHost.isRangeEditorOpen = true
            rangeEditorButton.disabled = true
            try {
              const rangeEditorHandle = await openInteraction3dRangeEditor({
                component: {
                  ...editorHost.component,
                  properties: structuredClone(buildRuntimeProperties()),
                },
                document: editorHost.documentApi,
                states: editorHost.states,
                onSave(savedLightRegion: any) {
                  if (editorHost.isDisposed || !editorHost.isAccessAllowed)
                    throw new Error('灯光配置已关闭，请重新打开。')
                  editorHost.draftProperties.lightRegionOverrides = structuredClone(savedLightRegion)
                  refreshEditorPreview()
                },
                onClose() {
                  editorHost.subEditorHandle = null
                  editorHost.isRangeEditorOpen = false
                  editorHost.isDisposed || renderPanel()
                },
              })
              if (editorHost.isDisposed || !editorHost.isAccessAllowed) {
                rangeEditorHandle.close()
                return
              }
              editorHost.subEditorHandle = rangeEditorHandle
            } catch (rangeEditorError: any) {
              editorHost.isRangeEditorOpen = false
              editorHost.isDisposed || (editorHost.errorMessageElement.textContent = rangeEditorError.message)
            } finally {
              editorHost.isDisposed || renderPanel()
            }
          }
        })
      if (!rangeEditorButton) return
      rangeEditorButton.dataset ||= {}
      rangeEditorButton.dataset.interaction3dRangeEditor = 'true'
      rangeEditorButton.disabled = editorHost.isRangeEditorOpen || !editorHost.draftProperties.sceneId
      rangeSectionElement.append(
        rangeEditorButton,
        editorHost.createElement('p', 'i3d-note', '在独立弹窗中拖动范围；保存范围后，再点击“保存配置”保存到当前控件。'),
      )
    }
    const {
      container: itemListContainerElement,
      headingElement: lightHeadingElement,
      actionsElement: lightListActionsElement,
      addableModels: addItemButton,
    } = createItemListHeading(editorHost, {
      createConfigSection,
      listAddableModels,
      openAddDialog,
      isLightEditor: editorHost.deviceKind === 'light',
    })
    currentContainer = itemListContainerElement
    const isLightEditor = editorHost.deviceKind === 'light',
      lightCombinationList: any[] = editorHost.draftProperties.lightCombinations || [],
      groupedCurtainModelIdSet = new Set(
        editorHost.isCoverMode
          ? editorHost.getCurtainGroupList().flatMap((sceneFloorProbe: any) => sceneFloorProbe.memberIds)
          : [],
      ),
      groupedLightModelIdSet = new Set(
        isLightEditor ? lightCombinationList.flatMap((combinationProbe: any) => combinationProbe.memberIds || []) : [],
      ),
      floorItems = (
        editorHost.isCoverMode
          ? [
              ...editorHost.getCurtainGroupList().map((groupCandidateEntry: any) => ({
                ...groupCandidateEntry,
                id: curtainGroupEntryId(groupCandidateEntry),
                label: (groupCandidateEntry.label || '双层窗帘') + '（组合）',
              })),
              ...editorHost
                .getItemList()
                .filter((unboundItemProbe: any) => !groupedCurtainModelIdSet.has(unboundItemProbe.id)),
            ]
          : isLightEditor
            ? [
                ...lightCombinationList.map((combinationEntry: any) => ({
                  ...combinationEntry,
                  label: (combinationEntry.label || '灯光组合') + '（组合）',
                })),
                ...editorHost
                  .getItemList()
                  .filter((unboundLightProbe: any) => !groupedLightModelIdSet.has(unboundLightProbe.id)),
              ]
            : editorHost.getItemList()
      ).filter(
        (optionEntry: any) =>
          optionEntry.floorId === editorHost.floorSelection ||
          (editorHost.usesModelBinding &&
            !editorHost.sceneMetadata.floors.some(
              (existingFloorItemProbe: any) => existingFloorItemProbe.id === optionEntry.floorId,
            )),
      ),
      curtainGroupOptions = editorHost.selectedCurtainGroupId
        ? curtainGroupEntryId(editorHost.findCurtainGroupOf(editorHost.selectedCurtainGroupId))
        : editorHost.describeGroupFieldValue()
    // 「当前按钮」初值在兜底之后再取（上面的兜底会改写 text）。
    !floorItems.some((itemProbe: any) => itemProbe.id === curtainGroupOptions) &&
      !editorHost.selectedCurtainGroupId &&
      (editorHost.text = floorItems[0]?.id || '')
    floorItems.length &&
      createPickerRow({
        rowContainer: lightHeadingElement,
        rowLabel: editorHost.isDeviceKind ? '当前设备' : '当前按钮',
        currentLabel:
          floorItems.find((itemProbe: any) => itemProbe.id === editorHost.describeGroupFieldValue())?.label || '',
        onOpen: () =>
          openCurrentItemPicker({
            editorHost,
            floorItems,
            isLightEditor,
            lightCombinationList,
            onPicked: (pickedItemId: string) => {
              editorHost.text = pickedItemId
              editorHost.selectedCurtainGroupId = ''
              refreshEditorPreview()
              renderPanel()
            },
          }),
      })
    const activeCurtainGroup =
      editorHost.isCoverMode &&
      editorHost
        .getCurtainGroupList()
        .find((curtainGroupProbe: any) => curtainGroupEntryId(curtainGroupProbe) === editorHost.text)
    if (activeCurtainGroup) {
      renderCurtainGroupSection(activeCurtainGroup)
      appendPopupPositionSection(deps, curtainGroupEntryId(activeCurtainGroup))
      placePopupPositionSectionAboveFocus(editorHost.panelElement)
      editorHost.panelElement.append(editorHost.errorMessageElement)
      saveButtonElement.disabled =
        editorHost.isSaving ||
        !editorHost.isAccessAllowed ||
        editorHost.isCameraEditing ||
        editorHost.isCameraCommandPending
      return
    }
    const activeLightCombination =
      isLightEditor && lightCombinationList.find((combinationProbe: any) => combinationProbe.id === editorHost.text)
    if (activeLightCombination) {
      renderLightCombinationSection(activeLightCombination)
      appendPopupPositionSection(deps, activeLightCombination.id)
      placePopupPositionSectionAboveFocus(editorHost.panelElement)
      editorHost.panelElement.append(editorHost.errorMessageElement)
      saveButtonElement.disabled =
        editorHost.isSaving ||
        !editorHost.isAccessAllowed ||
        editorHost.isCameraEditing ||
        editorHost.isCameraCommandPending
      return
    }
    const vector = editorHost.getItemList().find((matchedItemProbe: any) => matchedItemProbe.id === editorHost.text)
    // 壁挂炉已提前 return 到独立整面板，这里不再调采暖段。
    if (vector) {
      const matchedLightCombination = isLightEditor && editorHost.findLightCombinationOf?.(vector.id)
      const removeItemButton = editorHost.createButton(
        editorHost.isDeviceKind ? '删除此设备' : '删除此' + editorHost.kindLabel + '按钮',
        () => {
          editorHost.pickerGeneration++
          editorHost.pickerHandle?.close()
          editorHost.setItemList(
            editorHost.getItemList().filter((removedItemProbe: any) => removedItemProbe.id !== vector.id),
          )
          editorHost.isCoverMode &&
            editorHost.findCurtainGroupOf(vector.id) &&
            (editorHost.draftProperties.environment.curtainGroups = editorHost
              .getCurtainGroupList()
              .filter((groupMemberProbe: any) => !groupMemberProbe.memberIds.includes(vector.id)))
          editorHost.text = ''
          editorHost.selectedCurtainGroupId = ''
          refreshEditorPreview()
          renderPanel()
        },
      )
      removeItemButton.className = 'i3d-remove-light'
      const matchedCurtainGroup = editorHost.isCoverMode && editorHost.findCurtainGroupOf(vector.id)
      matchedCurtainGroup &&
        createConfigSection('组合成员').append(
          editorHost.createElement(
            'p',
            'i3d-note',
            '这里只调整成员模型、实体、图标和帘布；入口位置、大小、隐藏方式和聚焦视角由组合统一管理。',
          ),
          editorHost.createButton('返回组合入口设置', () => {
            ;(editorHost.text = curtainGroupEntryId(matchedCurtainGroup)),
              (editorHost.selectedCurtainGroupId = ''),
              refreshEditorPreview(),
              renderPanel()
          }),
        )
      matchedLightCombination &&
        createConfigSection('组合成员').append(
          editorHost.createElement(
            'p',
            'i3d-note',
            '这里只调整成员灯光的设备绑定与外观；入口位置、大小、隐藏方式和聚焦视角由组合统一管理。',
          ),
          editorHost.createButton('返回组合入口设置', () => {
            editorHost.text = matchedLightCombination.id
            refreshEditorPreview()
            renderPanel()
          }),
        )
      currentContainer = createConfigSection('基础绑定')
      if (isLightEditor && !matchedLightCombination && typeof currentContainer?.append === 'function') {
        const otherUngroupedLights = editorHost
          .getItemList()
          .filter(
            (candidateLight: any) =>
              candidateLight.id !== vector.id &&
              candidateLight.floorId === vector.floorId &&
              !editorHost.findLightCombinationOf?.(candidateLight.id),
          )
        const combineLightButton = editorHost.createButton('创建组合', () => openLightCombinationDialog(vector, false))
        combineLightButton.disabled = !otherUngroupedLights.length
        combineLightButton.setAttribute('aria-haspopup', 'dialog')
        if (!otherUngroupedLights.length) combineLightButton.title = '本层没有其他未组合的灯光'
        lightListActionsElement?.append(combineLightButton)
      }
      const isBathHeaterMode =
          editorHost.deviceKind === 'bath-heater' ||
          (editorHost.deviceKind === 'climate' && vector.climateType === 'bath-heater'),
        isPurifierMode = editorHost.deviceKind === 'purifier',
        isWaterHeaterMode = editorHost.deviceKind === 'water-heater',
        isFanMode = editorHost.deviceKind === 'fan',
        isExhaustFanMode = editorHost.deviceKind === 'exhaust-fan',
        bindingContainer = isBathHeaterMode || isPurifierMode || isWaterHeaterMode || isFanMode || isExhaustFanMode
      // 空调分类仍可把空调模型标成浴霸面板；浴霸分类只绑浴霸模型，不再提供类型切换。
      if (editorHost.deviceKind === 'climate') {
        const climateTypeFieldElement = editorHost.createElement('div', 'i3d-climate-type-field'),
          climateTypeOptionsElement = editorHost.createElement('div', 'i3d-climate-type-options')
        climateTypeOptionsElement.setAttribute('role', 'group')
        climateTypeOptionsElement.setAttribute('aria-label', '设备类型')
        climateTypeFieldElement.append(editorHost.createElement('span', '', '设备类型'), climateTypeOptionsElement)
        for (const [climateTypeValue, climateTypeLabel] of [
          ['air-conditioner', '空调'],
          ['bath-heater', '浴霸'],
        ] as [string, string][]) {
          const climateTypeButton = editorHost.createElement('button', '', climateTypeLabel)
          climateTypeButton.type = 'button'
          const isActiveClimateType = (isBathHeaterMode ? 'bath-heater' : 'air-conditioner') === climateTypeValue
          climateTypeButton.setAttribute('aria-pressed', String(isActiveClimateType))
          climateTypeButton.addEventListener('click', () => {
            isActiveClimateType || ((vector.climateType = climateTypeValue), refreshEditorPreview(), renderPanel())
          })
          climateTypeOptionsElement.append(climateTypeButton)
        }
        currentContainer.append(climateTypeFieldElement)
      }
      bindingContainer && !vector.entityId && (vector.clickAction = 'focus')
      const bindingRowElement = currentContainer,
        nameRowElement = createConfigRow(bindingRowElement),
        nameInputElement = editorHost.createElement('input')
      if (
        ((nameInputElement.value = vector.label),
        (nameInputElement.maxLength = 128),
        nameInputElement.addEventListener('change', () => {
          vector.label = nameInputElement.value.trim() || editorHost.kindLabel
          refreshEditorPreview()
        }),
        createSettingRow(nameRowElement, '名称', nameInputElement),
        editorHost.usesModelBinding)
      ) {
        const floorModelCandidates = (editorHost.sceneMetadata.floors as ReadonlyArray<Record<string, unknown>>)
            .filter((candidateFloorProbe) => candidateFloorProbe.id === editorHost.floorSelection)
            .flatMap((candidateFloor) =>
              filterClimateModels(
                (candidateFloor[editorHost.collectionKey] || []) as ReadonlyArray<PickerChoiceRecord>,
                editorHost.deviceKind,
              ).map((modelCandidateEntry) => ({
                floor: candidateFloor,
                model: modelCandidateEntry,
                key: String(candidateFloor.id) + '/' + String(modelCandidateEntry.id),
              })),
            ),
          currentModelKey = vector.floorId + '/' + vector.modelId,
          currentModelPresent = floorModelCandidates.some(
            (candidateKeyProbe) => candidateKeyProbe.key === currentModelKey,
          ),
          occupiedModelKeys = new Set(
            (editorHost.getCollectionItemList() as ReadonlyArray<PickerChoiceRecord>)
              .filter(
                (occupiedItemProbe) =>
                  occupiedItemProbe !== vector && occupiedItemProbe.floorId === editorHost.floorSelection,
              )
              .map((occupiedItemProbe) => occupiedItemProbe.floorId + '/' + occupiedItemProbe.modelId),
          ),
          // 模型绑定型是「关联X模型」，灯组型（不需要选模型）是「关联灯组」（上游同口径）。
          associateModelLabel = editorHost.usesModelBinding ? '关联' + editorHost.kindLabel + '模型' : '关联灯组'
        /** 关联模型选择器（上游 `v475('associate')`）：已占用模型禁用，当前项标「当前关联」。 */
        function openAssociateModelPicker() {
          const pickerGeneration = ++editorHost.pickerGeneration,
            pickerChoices: ConfigurationChoice[] = floorModelCandidates.map((modelKeyEntry) => {
              const isCurrentModel = modelKeyEntry.key === currentModelKey,
                isOccupied = !isCurrentModel && occupiedModelKeys.has(modelKeyEntry.key)
              return {
                id: modelKeyEntry.key,
                label: editorHost.describeItem(modelKeyEntry.model),
                icon: modelKeyEntry.model.icon || editorHost.defaultIcon,
                wrapLabel: true,
                disabled: isOccupied,
                state: isCurrentModel || isOccupied ? 'configured' : 'remaining',
                detail: isCurrentModel ? '当前关联' : isOccupied ? '已配置' : '未配置 · 点击选择',
              }
            })
          currentModelPresent ||
            pickerChoices.unshift({
              id: currentModelKey,
              label: '原模型已移除，请重新选择',
              icon: editorHost.defaultIcon,
              wrapLabel: true,
              disabled: true,
              state: 'missing',
              // 关联选择器 detail 文案取「保留了什么」。
              detail: '原实体绑定和按钮设置保留',
            })
          editorHost.pickerHandle?.close()
          const pickerHandle = openConfigurationPicker({
            document: editorHost.editorDialogElement.ownerDocument,
            title: editorHost.usesModelBinding ? '关联' + editorHost.kindLabel + '模型' : '关联灯组',
            kicker: 'MODEL SELECTION',
            unit: '模型',
            description:
              '当前楼层：' +
              (String(
                (editorHost.sceneMetadata.floors as ReadonlyArray<Record<string, unknown>>).find(
                  (floorProbe) => floorProbe.id === editorHost.floorSelection,
                )?.name ?? '',
              ).trim() || '未知楼层') +
              '。选择新的关联模型，已占用的模型不可重复关联。最后点击“保存配置”应用修改。',
            summary: configurationProgress({
              requiresModel: true,
              bindings: floorModelCandidates.map((candidateEntry) => candidateEntry.model),
            }),
            selectedId: currentModelKey,
            emptyMessage: '当前楼层没有可选模型。',
            sections: [{ options: pickerChoices }],
            async onSelect(pickedModelKey: string) {
              const matchedModel = floorModelCandidates.find(
                (matchedModelCandidate: any) => matchedModelCandidate.key === pickedModelKey,
              )
              if (
                editorHost.isDisposed ||
                !editorHost.isAccessAllowed ||
                pickerGeneration !== editorHost.pickerGeneration
              )
                throw new Error('该配置已变更，请重新选择。')
              if (!matchedModel) throw new Error('该模型已变更，请重新选择。')
              pickedModelKey === currentModelKey ||
                ((vector.floorId = matchedModel.floor.id),
                (vector.modelId = matchedModel.model.id),
                delete vector.focusCamera,
                delete vector.followCamera,
                refreshEditorPreview(),
                renderPanel())
            },
            onClose() {
              editorHost.pickerHandle === pickerHandle && (editorHost.pickerHandle = null)
            },
          })
          editorHost.isDisposed || !editorHost.isAccessAllowed || pickerGeneration !== editorHost.pickerGeneration
            ? pickerHandle.close()
            : (editorHost.pickerHandle = pickerHandle)
        }
        createPickerRow({
          rowContainer: nameRowElement,
          rowLabel: associateModelLabel,
          currentLabel: currentModelPresent
            ? editorHost.describeItem(
                floorModelCandidates.find((candidateKeyProbe: any) => candidateKeyProbe.key === currentModelKey)?.model,
              )
            : '原模型已移除，请重新选择',
          onOpen: openAssociateModelPicker,
        })
        currentModelPresent ||
          currentContainer.append(
            editorHost.createElement('p', 'i3d-note', '原模型已移除，请重新选择。已保存的实体绑定和按钮设置仍然保留。'),
          )
      }
      currentContainer = bindingRowElement
      const deviceIdOfEntity = (entityId: any) => {
          const boundCatalogEntry = editorHost.entities.find((catalogProbe: any) => catalogProbe.entityId === entityId)
          return boundCatalogEntry?.deviceId || boundCatalogEntry?.device_id || ''
        },
        temperatureHumidityPickerKinds = () => vector.deviceId || deviceIdOfEntity(vector.entityId),
        openDeviceChangeDialog = async (onConfirm: any, bodyHint: any, dialogTitle = '更换设备') => {
          const confirmed = await shellConfirm({
            title: dialogTitle,
            message: String(bodyHint || ''),
            confirmLabel: '确定更换',
            cancelLabel: '取消',
            tone: 'danger',
          })
          if (
            confirmed &&
            !editorHost.isDisposed &&
            editorHost.isAccessAllowed &&
            editorHost.getItemList().includes(vector)
          )
            onConfirm()
        },
        openItemPicker = async (targetField: any, itemPickerTrigger: any) => {
          const isEntityField = ++editorHost.pickerGeneration
          editorHost.errorMessageElement.textContent = ''
          if (targetField === 'entity' && isExhaustFanMode && !vector.deviceId) {
            editorHost.errorMessageElement.textContent = '请先选择排气扇设备，再选择该设备下的主实体。'
            return
          }
          try {
            const pickerMethod = editorHost.pickers?.[targetField === 'powerEntity' ? 'entity' : targetField]
            if (!pickerMethod) throw new Error('选择器尚未准备好，请保存后刷新页面。')
            const itemPickerHandle = await pickerMethod({
              trigger: itemPickerTrigger,
              deviceIcon: editorHost.defaultIcon,
              deviceKind: itemPickerDeviceKind(
                targetField,
                editorHost.deviceKind,
                editorHost.isMediaDeviceMode,
                isBathHeaterMode,
              ),
              onVerifyStatus(verifyStatusMessage: string) {
                if (
                  !editorHost.isDisposed &&
                  isEntityField === editorHost.pickerGeneration &&
                  editorHost.getItemList().includes(vector)
                )
                  editorHost.errorMessageElement.textContent = verifyStatusMessage
              },
              onVerifyError(verifyErrorMessage: string) {
                if (
                  !editorHost.isDisposed &&
                  isEntityField === editorHost.pickerGeneration &&
                  editorHost.getItemList().includes(vector)
                )
                  editorHost.errorMessageElement.textContent = verifyErrorMessage
              },
              entityFilter:
                bindingContainer && targetField === 'entity' && vector.deviceId
                  ? (deviceIdFilterProbe: any) =>
                      (deviceIdFilterProbe.deviceId || deviceIdFilterProbe.device_id) === vector.deviceId
                  : undefined,
              current: itemPickerCurrentValue(targetField, {
                vector,
                bindingContainer,
                temperatureHumidityKinds: temperatureHumidityPickerKinds,
              }),
              onSelect(pickedDevice: any, pickedDeviceEntity: any) {
                if (
                  !(
                    editorHost.isDisposed ||
                    !editorHost.isAccessAllowed ||
                    isEntityField !== editorHost.pickerGeneration ||
                    !editorHost.getItemList().includes(vector)
                  )
                ) {
                  if (
                    ((targetField === 'entity' || targetField === 'powerEntity') &&
                      ((editorHost.entities = editorHost.pickers.entityCatalog?.() || editorHost.entities),
                      pickedDeviceEntity?.entityId === pickedDevice &&
                        (editorHost.entities = [
                          ...editorHost.entities.filter(
                            (newCatalogEntryProbe: any) => newCatalogEntryProbe.entityId !== pickedDevice,
                          ),
                          pickedDeviceEntity,
                        ])),
                    targetField === 'device')
                  ) {
                    const boundDeviceId = bindingContainer ? temperatureHumidityPickerKinds() : vector.deviceId,
                      pickedDeviceId = pickedDevice?.deviceId || '',
                      hasBoundExtras =
                        bindingContainer &&
                        !!(
                          vector.entityId ||
                          vector.extraControls?.length ||
                          vector.bathEffects?.length ||
                          vector.airflowEntityId ||
                          vector.runEntityId ||
                          vector.speedEntityId ||
                          vector.directionEntityId ||
                          vector.workingState ||
                          vector.statusRules
                        ),
                      hasDeviceChanged = boundDeviceId !== pickedDeviceId || (!pickedDeviceId && hasBoundExtras),
                      clearDeviceExtras = () => {
                        hasDeviceChanged &&
                          (delete vector.mainEntityId,
                          replacePrimaryExtras(vector, pickedDeviceId),
                          delete vector.bathEffects,
                          delete vector.airflowEntityId,
                          // 风扇/吊扇的动画来源：跟随实体与反转状态只属于原设备。
                          delete vector.runEntityId,
                          delete vector.speedEntityId,
                          delete vector.directionEntityId,
                          delete vector.reverseState,
                          delete vector.workingState,
                          delete vector.statusRules,
                          delete vector.batteryEntityId,
                          delete vector.chargingEntityId,
                          delete vector.chargingStates,
                          delete vector.animationEntityId,
                          // 胎压：解绑/换设备只关掉并清空轮位，样式字段保留。
                          vector.tirePressure &&
                            (vector.tirePressure = {
                              ...vector.tirePressure,
                              enabled: false,
                              wheels: {},
                            }),
                          editorHost.deviceKind === 'smallcar' &&
                            (delete vector.presenceEntityId, delete vector.presenceStates, delete vector.openings))
                        const isSameDeviceId = bindingContainer && !!pickedDeviceId && boundDeviceId === pickedDeviceId
                        if (
                          ((vector.deviceId = pickedDevice?.deviceId || ''),
                          (vector.deviceName = pickedDevice?.name || ''),
                          isSameDeviceId || (vector.entityId = ''),
                          pickedDevice &&
                            (editorHost.map.set(pickedDevice.deviceId, pickedDevice),
                            (editorHost.entities = [
                              ...editorHost.entities.filter(
                                (deviceEntityProbe: any) =>
                                  (deviceEntityProbe.deviceId || deviceEntityProbe.device_id) !== pickedDevice.deviceId,
                              ),
                              ...(pickedDevice.entities || []),
                            ])),
                          editorHost.deviceKind === 'smallcar')
                        ) {
                          const defaultCarBinding = standardCarBindings(
                            deviceEntityCatalog(
                              editorHost.entities,
                              vector.deviceId,
                              editorHost.latestStates || editorHost.states,
                            ),
                          )
                          for (const carBindingFieldName of ['batteryEntityId', 'chargingEntityId'])
                            vector[carBindingFieldName] ||
                              (vector[carBindingFieldName] = (defaultCarBinding as any)[carBindingFieldName])
                        }
                        // 光伏板换设备后按新设备的实时属性重算候选发电来源，唯一候选自动绑定。
                        if (editorHost.deviceKind === 'solar-panel' && pickedDeviceId && hasDeviceChanged) {
                          const suggestedSolarSourceId = suggestedSolarSource(
                            solarOptions(
                              vector,
                              editorHost.entities.filter(
                                (solarEntityProbe: any) =>
                                  (solarEntityProbe.deviceId || solarEntityProbe.device_id) === pickedDeviceId,
                              ),
                            ),
                          )
                          suggestedSolarSourceId && bindSolarSource(vector, suggestedSolarSourceId)
                        }
                        // 游戏机：绑定设备后自动挑唯一候选主实体（多候选留空）。
                        autoPickGameMainEntity(vector, editorHost.deviceKind, pickedDevice?.entities || [])
                        refreshEditorPreview()
                        renderPanel()
                      }
                    ;(boundDeviceId || hasBoundExtras) && hasDeviceChanged
                      ? openDeviceChangeDialog(
                          clearDeviceExtras,
                          bindingContainer
                            ? '更换或解绑设备将清空原主实体、原设备附加功能和' +
                                (isWaterHeaterMode ? '指示灯' : '效果') +
                                '规则。关联设备和独立实体的弹窗功能保留。取消保留原配置，保存后生效。'
                            : editorHost.deviceKind === 'smallcar'
                              ? '更换或解绑设备将清空车辆状态、在家 / 离家、胎压和原设备附加功能绑定，胎压样式保留。关联设备和独立实体的弹窗功能保留。取消保留原配置，保存后生效。'
                              : genericDeviceProfile(editorHost.deviceKind)?.meter
                                ? '更换或解绑设备将移除原设备卡片，关联设备和独立实体的卡片保留。保存后生效。'
                                : '更换或解绑设备将清空原设备弹窗内容及状态灯规则，关联设备和独立实体的弹窗功能保留。保存后生效。',
                        )
                      : clearDeviceExtras()
                    return
                  } else {
                    if (targetField === 'vacuum') {
                      const nextVacuumPrimary = {
                        deviceId: pickedDevice?.deviceId || '',
                        entityId: pickedDevice?.entities?.length === 1 ? pickedDevice.entities[0].entityId : '',
                        deviceName: pickedDevice?.name || '',
                        relatedEntityIds: pickedDevice?.relatedEntityIds || [],
                        map: {
                          entityId: pickedDevice?.maps?.length === 1 ? pickedDevice.maps[0].entityId : '',
                        },
                      }
                      changePopupPrimary(
                        vector,
                        nextVacuumPrimary,
                        editorHost.entities,
                        (proceed, message) => {
                          void openDeviceChangeDialog(proceed, message)
                        },
                        () => {
                          Object.assign(vector, nextVacuumPrimary)
                          pickedDevice &&
                            ((vector.label = pickedDevice.name),
                            editorHost.map.set(pickedDevice.deviceId, pickedDevice))
                          refreshEditorPreview()
                          renderPanel()
                        },
                      )
                      return
                    } else if (targetField === 'entity' && (editorHost.isSpeakerMode || editorHost.isMediaDeviceMode)) {
                      changePopupPrimary(
                        vector,
                        { entityId: pickedDevice },
                        editorHost.entities,
                        (proceed, message) => {
                          void openDeviceChangeDialog(proceed, message)
                        },
                        () => {
                          vector.entityId = pickedDevice
                          refreshEditorPreview()
                          renderPanel()
                        },
                      )
                      return
                    } else {
                      if (targetField === 'powerEntity')
                        pickedDevice ? (vector.powerEntityId = pickedDevice) : delete vector.powerEntityId
                      else {
                        if (targetField === 'nas') {
                          if (pickedDevice) {
                            if (vector.statusSource?.deviceId === pickedDevice.deviceId) {
                              const metricOrderByEntityId = new Map<string, number>(
                                vector.statusSource.metrics.map((orderedMetricEntry: any, metricOrderIndex: any) => [
                                  orderedMetricEntry.entityId,
                                  metricOrderIndex,
                                ]),
                              )
                              pickedDevice.metrics.sort(
                                (comparedMetricEntry: any, otherMetricEntry: any) =>
                                  (metricOrderByEntityId.get(comparedMetricEntry.entityId) ?? Infinity) -
                                  (metricOrderByEntityId.get(otherMetricEntry.entityId) ?? Infinity),
                              )
                            }
                            if (
                              (vector.statusSource?.deviceId === pickedDevice.deviceId &&
                                Array.isArray(vector.statusSource.groupOrder) &&
                                (pickedDevice.groupOrder = [...vector.statusSource.groupOrder]),
                              vector.statusSource?.deviceId === pickedDevice.deviceId &&
                                Array.isArray(vector.statusSource.visibleMetrics))
                            ) {
                              const previouslyVisibleMetricSet = new Set(vector.statusSource.visibleMetrics)
                              pickedDevice.visibleMetrics = pickedDevice.metrics
                                .filter((visibleMetricProbe: any) =>
                                  previouslyVisibleMetricSet.has(visibleMetricProbe.entityId),
                                )
                                .map((visibleMetricEntry: any) => visibleMetricEntry.entityId)
                            }
                            vector.statusSource = pickedDevice
                            vector.entityId = ''
                            vector.clickAction = 'focus-panel'
                          } else delete vector.statusSource
                        } else {
                          if (targetField === 'entity' && editorHost.isDoorOpenerMode) {
                            if (pickedDevice !== vector.entityId) {
                              delete vector.switchMode
                              delete vector.switchOpenState
                            }
                            vector.entityId = pickedDevice
                            refreshEditorPreview()
                            renderPanel()
                            return
                          } else if (targetField === 'icon') vector.icon = pickedDevice
                          else if (targetField === 'gameMain') {
                            // 主实体只写 `mainEntityId`，同时从附加功能里摘掉。
                            if (
                              pickedDevice &&
                              vector.deviceId &&
                              deviceIdOfEntity(pickedDevice) &&
                              deviceIdOfEntity(pickedDevice) !== vector.deviceId
                            ) {
                              editorHost.errorMessageElement.textContent = '主实体必须属于当前游戏机设备。'
                              return
                            }
                            pickedDevice
                              ? ((vector.mainEntityId = pickedDevice),
                                (vector.extraControls = (vector.extraControls || []).filter(
                                  (gameMainDuplicateProbe: any) => gameMainDuplicateProbe.entityId !== pickedDevice,
                                )),
                                refreshEditorPreview())
                              : (delete vector.mainEntityId, refreshEditorPreview())
                            renderPanel()
                            return
                          } else {
                            if (bindingContainer) {
                              const currentDeviceId = temperatureHumidityPickerKinds(),
                                nextDeviceId = pickedDevice ? deviceIdOfEntity(pickedDevice) : currentDeviceId
                              if (pickedDevice && vector.deviceId && nextDeviceId !== vector.deviceId) {
                                editorHost.errorMessageElement.textContent =
                                  '主实体必须属于已绑定的设备；如需更换，请先更换绑定设备。'
                                return
                              }
                              const hasEntityChanged = !!(
                                  pickedDevice &&
                                  pickedDevice !== vector.entityId &&
                                  (!currentDeviceId || currentDeviceId !== nextDeviceId)
                                ),
                                applyPickedPurifierEntity = () => {
                                  hasEntityChanged
                                    ? (replacePrimaryExtras(vector, nextDeviceId),
                                      delete vector.bathEffects,
                                      delete vector.airflowEntityId,
                                      delete vector.runEntityId,
                                      delete vector.speedEntityId,
                                      delete vector.directionEntityId,
                                      delete vector.reverseState,
                                      delete vector.workingState,
                                      delete vector.statusRules,
                                      delete vector.deviceName)
                                    : isBathHeaterMode &&
                                      (vector.bathEffects = (vector.bathEffects || []).filter(
                                        (bathEffectFilterProbe: any) =>
                                          bathEffectFilterProbe.entityId !== vector.entityId ||
                                          bathEffectFilterProbe.entityId === pickedDevice ||
                                          vector.extraControls?.some(
                                            (keptExtraControlProbe: any) =>
                                              keptExtraControlProbe.entityId === bathEffectFilterProbe.entityId,
                                          ),
                                      ))
                                  !pickedDevice && currentDeviceId && (vector.deviceId = currentDeviceId)
                                  vector.entityId = pickedDevice
                                  isPurifierMode &&
                                    vector.airflowEntityId === pickedDevice &&
                                    delete vector.airflowEntityId
                                  ;['runEntityId', 'speedEntityId', 'directionEntityId'].forEach(
                                    (fanEntityBindingField: string) => {
                                      if (vector[fanEntityBindingField] !== pickedDevice) return
                                      delete vector[fanEntityBindingField]
                                      fanEntityBindingField === 'directionEntityId' && delete vector.reverseState
                                    },
                                  )
                                  vector.extraControls = (vector.extraControls || []).filter(
                                    (removedExtraControlProbe: any) =>
                                      removedExtraControlProbe.entityId !== pickedDevice,
                                  )
                                  pruneFloorHeating(vector)
                                  refreshEditorPreview()
                                  renderPanel()
                                }
                              hasEntityChanged &&
                              (vector.extraControls?.length ||
                                vector.bathEffects?.length ||
                                vector.airflowEntityId ||
                                vector.workingState ||
                                vector.statusRules)
                                ? openDeviceChangeDialog(
                                    applyPickedPurifierEntity,
                                    '更换为另一台设备的主实体将清空原设备附加功能和' +
                                      (isWaterHeaterMode ? '指示灯' : '效果') +
                                      '规则。关联设备和独立实体的弹窗功能保留。取消保留原配置，保存后生效。',
                                  )
                                : applyPickedPurifierEntity()
                              return
                            } else {
                              if (
                                [
                                  'climate',
                                  'bath-heater',
                                  'heating-boiler',
                                  'airer',
                                  'fan',
                                  'exhaust-fan',
                                  'purifier',
                                  'water-heater',
                                ].includes(editorHost.deviceKind) &&
                                (vector.extraControls?.length ||
                                  vector.extraDevices?.length ||
                                  vector.workingState ||
                                  vector.statusRules) &&
                                purifierDeviceChanged(editorHost.entities, vector.entityId, pickedDevice)
                              ) {
                                openDeviceChangeDialog(
                                  () => {
                                    vector.entityId = pickedDevice
                                    replacePrimaryExtras(vector, deviceIdOfEntity(pickedDevice))
                                    vector.extraControls = (vector.extraControls || []).filter(
                                      (otherControlProbe: any) => otherControlProbe.entityId !== pickedDevice,
                                    )
                                    pruneFloorHeating(vector)
                                    delete vector.workingState
                                    delete vector.statusRules
                                    refreshEditorPreview()
                                    renderPanel()
                                  },
                                  '更换设备会清除原设备附加功能和指示灯规则，避免使用旧设备状态。关联设备和独立实体的弹窗功能保留。取消将保留原绑定；外层保存后才正式生效。',
                                  '更换' + (editorHost.deviceKind === 'fan' ? '风扇' : editorHost.kindLabel) + '设备',
                                )
                                return
                              } else {
                                vector.entityId = pickedDevice
                                ;[
                                  'climate',
                                  'bath-heater',
                                  'heating-boiler',
                                  'airer',
                                  'fan',
                                  'exhaust-fan',
                                  'purifier',
                                  'water-heater',
                                ].includes(editorHost.deviceKind) &&
                                  (vector.extraControls = (vector.extraControls || []).filter(
                                    (otherControlProbe: any) => otherControlProbe.entityId !== pickedDevice,
                                  ))
                                pruneFloorHeating(vector)
                              }
                            }
                          }
                        }
                      }
                    }
                  }
                  refreshEditorPreview()
                  renderPanel()
                }
              },
            })
            editorHost.isDisposed || !editorHost.isAccessAllowed || isEntityField !== editorHost.pickerGeneration
              ? itemPickerHandle?.close()
              : (editorHost.pickerHandle = itemPickerHandle)
          } catch (itemPickerError: any) {
            !editorHost.isDisposed &&
              isEntityField === editorHost.pickerGeneration &&
              (editorHost.errorMessageElement.textContent = itemPickerError.message)
          }
        },
        itemEntityMetadata = editorHost.entities.find(
          (metadataLookupProbe: any) => metadataLookupProbe.entityId === vector.entityId,
        )
      const renderDeviceScreenImageSection = (
        sectionTitle: string,
        imageAlt: string,
        uploadAriaLabel: string,
        emptyStatusText: string,
        noteText: string,
      ) =>
        appendDeviceScreenImageSection(
          { editorHost, vector, createConfigSection, refreshEditorPreview, currentContainer },
          sectionTitle,
          imageAlt,
          uploadAriaLabel,
          emptyStatusText,
          noteText,
        )
      if (editorHost.isNasMode)
        appendNasMetricChooser(currentContainer, {
          editorHost,
          vector,
          createConfigSection,
          createSettingRow,
          openItemPicker,
          refreshEditorPreview,
          renderPanel,
        })
      const boundEntityPickerButton = editorHost.createButton(
        '',
        () => void openItemPicker('entity', boundEntityPickerButton),
      )
      const boundEntityPlaceholder = editorHost.usesModelBinding
        ? '选择' + editorHost.kindLabel + '实体'
        : '选择灯或开关'
      if (
        ((boundEntityPickerButton.className = 'i3d-picker-button'),
        // `title` 保留实体 ID（排障用），按钮文案只印名字。
        (boundEntityPickerButton.title = vector.entityId || boundEntityPlaceholder),
        boundEntityPickerButton.append(
          editorHost.createElement(
            'span',
            '',
            catalogEntityLabel(editorHost, vector.entityId) ||
              (vector.entityId ? '已绑定实体' : boundEntityPlaceholder),
          ),
        ),
        !editorHost.isGenericDeviceMode &&
          !editorHost.isVacuumMode &&
          (!editorHost.isNasMode || (!!vector.entityId && !vector.statusSource)) &&
          createSettingRow(
            currentContainer,
            editorHost.isNasMode ? '指示灯状态实体（旧版兼容）' : bindingContainer ? '主实体（选填）' : '绑定实体',
            boundEntityPickerButton,
          ),
        bindingContainer)
      ) {
        const deviceBindingButton = editorHost.createButton(
          vector.deviceName ||
            vector.deviceId ||
            (temperatureHumidityPickerKinds()
              ? '跟随主实体所属设备'
              : '选择' +
                (isExhaustFanMode
                  ? '排气扇'
                  : isFanMode
                    ? '风扇'
                    : isWaterHeaterMode
                      ? '热水器'
                      : isPurifierMode
                        ? '净化器'
                        : '浴霸') +
                '设备'),
          () => void openItemPicker('device', deviceBindingButton),
        )
        deviceBindingButton.className = 'i3d-picker-button'
        createSettingRow(currentContainer, '绑定设备', deviceBindingButton)
        currentContainer.append(
          editorHost.createElement(
            'p',
            'i3d-note',
            isExhaustFanMode
              ? '先选设备，再选择同设备下的 switch 或 fan 主实体。扇叶和吸入气流只随主实体启停，速度固定；附加功能独立控制。'
              : isFanMode
                ? '主实体选填。有 fan 主实体时读取标准能力；没有就绑定设备，在附加功能中选择开关、风速、正反转等。主实体与附加功能须属于同一设备，各功能独立控制。'
                : isWaterHeaterMode
                  ? '有热水器主实体可直接选择；没有就绑定设备，在附加功能中选择开关、温度、模式和状态。各功能独立控制。'
                  : isPurifierMode
                    ? '有主实体可直接选择；没有就绑定设备，在附加功能中选择开关、模式和状态。各功能独立控制。'
                    : '有标准主实体时可直接选择；没有主实体时，绑定设备并在附加功能中 DIY 暖风、换气和照明等控制。两者同时选择时须属于同一设备。主实体开关只控制主实体。',
          ),
        )
      }
      // 标准光影：每盏灯可自定义 3D 亮度/色温范围与默认光效，参数折算交给`withInteractionLightEffects`，舞台与面板共用一份口径。轻量柔光不走这里。
      const isStandardLightingMode =
        normalizeInteraction3dLightingMode(
          editorHost.draftProperties.lightingMode,
          editorHost.draftProperties.lightingModeVersion,
        ) === 'standard'
      const appendStandardLightEffectsEditor = () => {
        if (
          !isStandardLightingMode ||
          editorHost.usesModelBinding ||
          editorHost.isNasMode ||
          editorHost.isVacuumMode ||
          isFanMode ||
          isWaterHeaterMode ||
          isPurifierMode
        )
          return
        const effectsHostElement = editorHost.createElement('div')
        currentContainer.append(effectsHostElement)
        const standardEffectsEditor = createStandardLightEffectsEditor({
          document: hostDocumentOf(effectsHostElement),
          host: effectsHostElement,
          item: vector,
          isActive: () => !editorHost.isDisposed && editorHost.isAccessAllowed,
          onChange: () => refreshEditorPreview(),
          onPreview: (previewKind: string) =>
            editorHost.editorRuntime.focusCommand('preview-light-effect', vector.id, previewKind),
          onRestore: () => editorHost.editorRuntime.focusCommand('cancel-light-camera', vector.id),
        })
        const boundEffectsEntityId = vector.entityId || '',
          boundEffectsState = readBoundEntityState(editorHost.latestStates || editorHost.states, boundEffectsEntityId)
        standardEffectsEditor.refresh(
          lightState(
            boundEffectsEntityId,
            boundEffectsState,
            effectsCatalogEntry(editorHost.entities, boundEffectsEntityId),
          ),
        )
      }
      appendStandardLightEffectsEditor()
      // 光效色温兜底（F4）：仅灯具/开关需要，能调色温时跟随设备，否则给「默认暖白 / 跟随户型」二选一。
      if (
        !isStandardLightingMode &&
        !editorHost.usesModelBinding &&
        !editorHost.isNasMode &&
        !editorHost.isVacuumMode &&
        !isFanMode &&
        !isWaterHeaterMode &&
        !isPurifierMode
      ) {
        const temperatureFallbackContainer = editorHost.createElement('div')
        currentContainer.append(temperatureFallbackContainer)
        const resolveLightCapabilityState = () => {
          const boundLightEntityId = vector.entityId || '',
            lightStateStore = editorHost.latestStates || editorHost.states,
            boundLightState = lightStateStore?.get?.(boundLightEntityId) ?? lightStateStore?.[boundLightEntityId],
            boundCatalogEntry = editorHost.entities.find(
              (catalogEntity: any) => catalogEntity.entityId === boundLightEntityId,
            ) || { entityId: boundLightEntityId }
          return lightState(boundLightEntityId, boundLightState, boundCatalogEntry)
        }
        let renderedTemperatureState: string | undefined
        const syncTemperatureFallback = () => {
          const boundLightEntityId = vector.entityId || '',
            capabilityState = resolveLightCapabilityState(),
            temperatureState = boundLightEntityId
              ? boundLightEntityId.startsWith('switch.')
                ? 'fallback'
                : !boundLightEntityId.startsWith('light.') || !capabilityState.capabilitiesKnown
                  ? 'unknown'
                  : capabilityState.temperatureSupported
                    ? 'device'
                    : 'fallback'
              : 'unbound'
          if (temperatureState === renderedTemperatureState) return
          renderedTemperatureState = temperatureState
          temperatureFallbackContainer.replaceChildren()
          if (temperatureState === 'unbound') return
          if (temperatureState === 'device') {
            temperatureFallbackContainer.append(
              editorHost.createElement('p', 'i3d-note', '该灯支持调色温，光效跟随设备当前模式与回报。'),
            )
            return
          }
          if (temperatureState === 'unknown') {
            temperatureFallbackContainer.append(
              editorHost.createElement('p', 'i3d-note', '暂未确认该实体的色温能力，读取到能力后显示对应设置。'),
            )
            return
          }
          const temperatureFallbackRow = createSelectRow(
            temperatureFallbackContainer,
            '光效色温',
            [
              ['default', '默认暖白（3500K）'],
              ['floorplan', '跟随户型灯具色温'],
            ],
            vector.temperatureFallback === 'floorplan' ? 'floorplan' : 'default',
            (nextTemperatureFallback: string) => {
              vector.temperatureFallback = nextTemperatureFallback
              refreshEditorPreview()
            },
          )
          const temperatureFallbackSelect = temperatureFallbackRow?.querySelector?.('select')
          temperatureFallbackSelect &&
            (temperatureFallbackSelect.disabled = editorHost.isDisposed || !editorHost.isAccessAllowed)
          temperatureFallbackContainer.append(
            editorHost.createElement(
              'p',
              'i3d-note',
              '该实体不支持调色温，此设置仅影响 3D 光效。跟随时使用各灯具在户型图中设置的色温；彩光和白光模式仍优先跟随设备颜色。',
            ),
          )
        }
        syncTemperatureFallback()
      }
      if (
        (editorHost.isSpeakerMode &&
          currentContainer.append(
            editorHost.createElement(
              'p',
              'i3d-note',
              '绑定 media_player 后，播放、音量、进度和媒体库等控制按实体能力自动显示。智能音响使用彩色灯环，长条和立式音响使用状态灯；播放时亮起，暂停时微亮，空闲或离线时熄灭。',
            ),
          ),
        editorHost.isGenericDeviceMode)
      ) {
        const devicePickerButtonElement = editorHost.createButton(
          vector.deviceName || '选择设备',
          () => void openItemPicker('device', devicePickerButtonElement),
        )
        devicePickerButtonElement.className = 'i3d-picker-button'
        createSettingRow(
          currentContainer,
          genericDeviceProfile(editorHost.deviceKind)?.meter ? '绑定设备（选填）' : '绑定设备',
          devicePickerButtonElement,
        )
        if (editorHost.deviceKind === 'solar-panel' && vector.deviceId) {
          const solarSectionElement = createConfigSection('发电效果')
          editorHost.redrawSolarSection = () => {
            editorHost.refreshSolarStatus = () => {}
            editorHost.resetConfigSectionContent(solarSectionElement)
            const solarCandidates = solarOptions(
                vector,
                deviceEntityCatalog(editorHost.entities, vector.deviceId, editorHost.latestStates || editorHost.states),
              ),
              solarSelectOptions = solarCandidates.map(({ entityId, name, unit }) => [
                entityId,
                name +
                  (unit ? ` (${unit})` : '') +
                  (solarCandidates.some((candidate) => candidate.name === name && candidate.entityId !== entityId)
                    ? ` · ${entityId}`
                    : ''),
              ]),
              currentSolarEntityId = vector.animationEntityId
            currentSolarEntityId &&
              !solarSelectOptions.some(([candidateEntityId]) => candidateEntityId === currentSolarEntityId) &&
              solarSelectOptions.unshift([currentSolarEntityId, currentSolarEntityId + '（原绑定）'])
            const bindSolar = (pickedEntityId: string) => {
              bindSolarSource(vector, pickedEntityId)
              refreshEditorPreview()
              renderPanel()
            }
            createSelectRow(
              solarSectionElement,
              '发电中',
              [['', '不设置'], ...solarSelectOptions],
              currentSolarEntityId || '',
              (pickedSolarEntityId: any) => bindSolar(pickedSolarEntityId),
            )
            if (!currentSolarEntityId) {
              const recommendedSolarEntityId = suggestedSolarSource(solarCandidates),
                recommendedSolarOption = solarCandidates.find(
                  (candidate) => candidate.entityId === recommendedSolarEntityId,
                )
              recommendedSolarOption
                ? solarSectionElement.append(
                    editorHost.createButton('使用推荐 · ' + recommendedSolarOption.name, () =>
                      bindSolar(recommendedSolarEntityId),
                    ),
                  )
                : solarSectionElement.append(editorHost.createElement('p', 'i3d-note', '选择发电状态或实时发电功率。'))
              return
            }
            const solarStatusElement = editorHost.createElement('p', 'i3d-note')
            solarSectionElement.append(solarStatusElement)
            editorHost.refreshSolarStatus = () => {
              const solarState = solarOutput(vector, editorHost.latestStates || editorHost.states || {}),
                solarStatusText = solarState
                  ? solarState.active
                    ? '发电中，效果已开启'
                    : '效果已关闭'
                  : '状态未知，效果已关闭'
              solarStatusElement.textContent !== solarStatusText && (solarStatusElement.textContent = solarStatusText)
            }
            editorHost.refreshSolarStatus()
          }
          editorHost.redrawSolarSection()
        }
        if (editorHost.deviceKind === 'computer') {
          const computerPowerButton = editorHost.createButton(
            catalogEntityLabel(editorHost, vector.powerEntityId) ||
              (vector.powerEntityId ? '已绑定实体' : '选择电脑电源开关'),
            () => void openItemPicker('powerEntity', computerPowerButton),
          )
          computerPowerButton.className = 'i3d-picker-button'
          createSettingRow(currentContainer, '电脑开关实体', computerPowerButton)
          currentContainer.append(
            editorHost.createElement(
              'p',
              'i3d-note',
              '电源实体使用 switch 或 input_boolean。开关状态直接控制电脑屏幕明暗；不设置指示灯规则。',
            ),
          )
        }
        appendStatusOrGameMainSection(
          { editorHost, createConfigSection, createSettingRow, renderStatusRuleSection },
          currentContainer,
          vector,
          (mainEntityTrigger: HTMLElement) =>
            openGameMainEntityPicker({
              editorHost,
              item: vector,
              trigger: mainEntityTrigger,
              pickerGeneration: ++editorHost.pickerGeneration,
              deviceIdOfEntity,
              refreshEditorPreview,
              renderPanel,
            }),
        )
        editorHost.deviceKind === 'computer' &&
          renderDeviceScreenImageSection(
            '电脑开机屏幕图片',
            '电脑开机屏幕图片',
            '上传电脑屏幕图片',
            '开机时显示的图片',
            '开机时显示这张图片，关机时显示深色屏幕。支持 PNG、JPG/JPEG、WebP、SVG、GIF、BMP、TIFF、AVIF、HEIC/HEIF 和 ICO；图片保持原比例。',
          )
      }
      if (editorHost.deviceKind === 'smallcar')
        appendCarStatusSection({
          editorHost,
          vector,
          createConfigSection,
          createConfigRow,
          createSelectRow,
          createSettingRow,
          refreshEditorPreview,
          renderPanel,
          renderCarPresenceBlock,
          renderVehicleStateMapping,
          renderCarOpeningSection,
          renderAirPurifierBindingSection,
        })
      if (editorHost.isAirerMode) {
        const airerDirectionSectionElement = createConfigSection('实体升降方向')
        createSelectRow(
          airerDirectionSectionElement,
          '位置方向',
          [
            ['normal', '0% 最低，100% 最高'],
            ['reversed', '0% 最高，100% 最低'],
          ],
          vector.positionReversed === true ? 'reversed' : 'normal',
          (nextValue: string) => {
            vector.positionReversed = nextValue === 'reversed'
            refreshEditorPreview()
          },
        )
        createSelectRow(
          airerDirectionSectionElement,
          '升降指令',
          [
            ['normal', '打开对应上升，关闭对应下降'],
            ['reversed', '打开对应下降，关闭对应上升'],
          ],
          vector.liftReversed === true ? 'reversed' : 'normal',
          (nextValue: string) => {
            vector.liftReversed = nextValue === 'reversed'
            refreshEditorPreview()
          },
        )
        airerDirectionSectionElement.append(
          editorHost.createElement(
            'p',
            'i3d-note',
            '按实物选择。模型、图标和弹窗统一显示实际高低及升降；弹窗高度以 100% 为最高。位置方向与升降指令可分别设置。',
          ),
        )

        const airerMotionSectionElement = createConfigSection('升降动画')
        const animationReversedCheckbox = editorHost.createElement('input')
        animationReversedCheckbox.type = 'checkbox'
        animationReversedCheckbox.checked = vector.animationReversed === true
        animationReversedCheckbox.addEventListener('change', () => {
          vector.animationReversed = animationReversedCheckbox.checked
          refreshEditorPreview()
        })
        createSettingRow(airerMotionSectionElement, '动画方向反向', animationReversedCheckbox)
        airerMotionSectionElement.append(
          editorHost.createElement(
            'p',
            'i3d-note',
            '模型升降与实物相反时开启，仅反转动画，不改变升降按钮的控制方向。顶部安装高度和最大伸展距离在户型图中调整。',
          ),
        )
        const airerTravelSecondsInputElement = editorHost.createElement('input')
        airerTravelSecondsInputElement.type = 'number'
        airerTravelSecondsInputElement.min = '5'
        airerTravelSecondsInputElement.max = '180'
        airerTravelSecondsInputElement.step = '1'
        airerTravelSecondsInputElement.value = String(vector.travelSeconds || 20)
        airerTravelSecondsInputElement.addEventListener('change', () => {
          ;(vector.travelSeconds = Math.max(5, Math.min(180, Number(airerTravelSecondsInputElement.value) || 20))),
            refreshEditorPreview()
        })
        createSettingRow(airerMotionSectionElement, '无位置回传时全程耗时（秒）', airerTravelSecondsInputElement)
      }
      if (editorHost.deviceKind === 'water-heater') {
        const statusRuleSectionElement = createConfigSection('指示灯规则（可选）'),
          curtainMemberGroup = temperatureHumidityPickerKinds()
        renderStatusRuleSection(statusRuleSectionElement, vector, {
          deviceId: curtainMemberGroup,
          standardOnly: true,
        })
        curtainMemberGroup ||
          statusRuleSectionElement.append(
            editorHost.createElement(
              'p',
              'i3d-note',
              vector.entityId
                ? '当前实体没有可用的 HA 设备归属，请同步设备目录后重新打开配置，或更换绑定实体。'
                : '先选择主实体或绑定设备，再选择指示灯状态。',
            ),
          )
      }
      if (
        [
          'climate',
          'bath-heater',
          'airer',
          'fan',
          'exhaust-fan',
          'purifier',
          'water-heater',
          'heating-boiler',
        ].includes(editorHost.deviceKind) ||
        editorHost.isGenericDeviceMode ||
        editorHost.isMediaDeviceMode ||
        editorHost.isSpeakerMode ||
        editorHost.isVacuumMode
      ) {
        // 整段「附加功能」由 extra-sources-section 渲染（按设备分组的 chooser）。
        const extraSourcesSectionElement = createExtraSourcesSection({
          editorHost,
          createConfigSection,
          item: vector,
          primaryDeviceId: vector.deviceId || itemEntityMetadata?.deviceId || itemEntityMetadata?.device_id || '',
          usesDeviceCatalog:
            editorHost.isGenericDeviceMode ||
            editorHost.isMediaDeviceMode ||
            editorHost.isSpeakerMode ||
            editorHost.isVacuumMode ||
            editorHost.isCoverMode ||
            bindingContainer,
          refreshEditorPreview,
          renderPanel,
          onExtraControlChanged: (removedEntityId: string | null) => {
            if (removedEntityId && isPurifierMode && vector.airflowEntityId === removedEntityId)
              delete vector.airflowEntityId
            if (removedEntityId && isBathHeaterMode)
              vector.bathEffects = (vector.bathEffects || []).filter(
                (bathEffectProbe: any) => bathEffectProbe.entityId !== removedEntityId,
              )
            pruneFloorHeating(vector)
            isBathHeaterMode && editorHost.redrawBathEffects()
            isPurifierMode && editorHost.renderAirflowSection()
            editorHost.redrawDeviceMistSection()
            editorHost.redrawRangehoodSection()
            editorHost.redrawSolarSection()
          },
        })
        currentContainer = extraSourcesSectionElement
      }
      if (isWaterHeaterMode)
        appendFloorHeatingSection({
          editorHost,
          item: vector,
          refreshEditorPreview,
          createConfigSection,
          createSettingRow,
          createSelectRow,
        })
      if (isBathHeaterMode) {
        const bathAirflowSectionElement = createConfigSection('出风动画'),
          bathEffectHostElement = editorHost.createElement('div')
        bathAirflowSectionElement.append(bathEffectHostElement)
        editorHost.redrawBathEffects = () => {
          bathEffectHostElement.replaceChildren(),
            (editorHost.bathEffectEditorHandle = bathEffectEditor({
              item: vector,
              entities: editorHost.entities,
              states: () => editorHost.latestStates || editorHost.states,
              host: bathEffectHostElement,
              node: editorHost.createElement,
              select: createSelectRow,
              update: refreshEditorPreview,
              redraw: editorHost.redrawBathEffects,
            }))
        }
        editorHost.redrawBathEffects()
      }
      if (isPurifierMode) {
        const purifierAirflowSectionElement = createConfigSection('出风动画')
        editorHost.renderAirflowSection = () => {
          editorHost.resetConfigSectionContent(purifierAirflowSectionElement),
            purifierAirflowSectionElement.append(
              editorHost.createElement(
                'p',
                'i3d-note',
                '有主实体时默认自动跟随。DIY 选择运行开关，开启就出风，关闭就停止。',
              ),
            )
          const controlEntityIdSet = new Set(
              (vector.extraControls || []).map((controlEntityProbe: any) => controlEntityProbe.entityId),
            ),
            airflowOptions = editorHost.entities
              .filter(
                (airflowCandidateProbe: any) =>
                  controlEntityIdSet.has(airflowCandidateProbe.entityId) &&
                  /^(switch|fan|binary_sensor|input_boolean)\./.test(airflowCandidateProbe.entityId),
              )
              .map((airflowOptionEntry: any) => [airflowOptionEntry.entityId, airflowOptionEntry.name || '未命名实体'])
          vector.airflowEntityId &&
            !airflowOptions.some(([airflowOptionEntityId]: any) => airflowOptionEntityId === vector.airflowEntityId) &&
            airflowOptions.unshift([
              vector.airflowEntityId,
              // 失效选项同样只印名字：`sensor.xxx` 对用户没有语义。
              (catalogEntityLabel(editorHost, vector.airflowEntityId) || '已绑定实体') + '（当前不可用）',
            ]),
            createSelectRow(
              purifierAirflowSectionElement,
              '出风跟随',
              [['', vector.entityId ? '主实体（自动）' : '请选择运行开关'], ...airflowOptions],
              vector.airflowEntityId || '',
              (pickedAirflowEntityId: any) => {
                pickedAirflowEntityId
                  ? (vector.airflowEntityId = pickedAirflowEntityId)
                  : delete vector.airflowEntityId,
                  refreshEditorPreview(),
                  editorHost.refreshAirflowStatus()
              },
            )
          const airflowStatusElement = editorHost.createElement('p', 'i3d-note')
          purifierAirflowSectionElement.append(airflowStatusElement),
            (editorHost.refreshAirflowStatus = () => {
              const purifierStatus = purifierState(vector, editorHost.latestStates || editorHost.states)
              airflowStatusElement.textContent =
                '出风状态：' + (purifierStatus.available ? (purifierStatus.running ? '出风中' : '已停止') : '状态未知')
            }),
            editorHost.refreshAirflowStatus()
        }
        editorHost.renderAirflowSection()
      }
      if (['humidifier', 'aroma-diffuser'].includes(editorHost.deviceKind)) {
        const mistSectionElement = createConfigSection('喷雾动画')
        editorHost.redrawDeviceMistSection = () => {
          editorHost.resetConfigSectionContent(mistSectionElement)
          const extraControlEntityIdSet = new Set(
              (vector.extraControls || []).map((controlEntityProbe: any) => controlEntityProbe.entityId),
            ),
            mistSourceOptions = deviceEntityCatalog(
              editorHost.entities,
              vector.deviceId,
              editorHost.latestStates || editorHost.states,
            )
              .filter(
                (mistCandidateProbe: any) =>
                  isDeviceMistSource(mistCandidateProbe.entityId) &&
                  extraControlEntityIdSet.has(mistCandidateProbe.entityId),
              )
              .map((mistOptionEntry: any) => [mistOptionEntry.entityId, mistOptionEntry.name || '未命名实体'])
          vector.animationEntityId &&
            !mistSourceOptions.some(([mistOptionEntityId]: any) => mistOptionEntityId === vector.animationEntityId) &&
            mistSourceOptions.unshift([
              vector.animationEntityId,
              // 失效选项同样只印名字：`sensor.xxx` 对用户没有语义。
              (catalogEntityLabel(editorHost, vector.animationEntityId) || '已绑定实体') + '（当前不可用）',
            ]),
            createSelectRow(
              mistSectionElement,
              '喷雾开关实体',
              [['', '不绑定'], ...mistSourceOptions],
              vector.animationEntityId || '',
              (pickedMistEntityId: any) => {
                pickedMistEntityId ? (vector.animationEntityId = pickedMistEntityId) : delete vector.animationEntityId,
                  refreshEditorPreview(),
                  editorHost.redrawDeviceMistSection()
              },
            ),
            mistSectionElement.append(
              editorHost.createElement(
                'p',
                'i3d-note',
                '从已选附加功能中选择开关。HA 回报开启时喷雾，关闭或不可用时停止；喷雾效果固定。',
              ),
            )
          const mistStatusElement = editorHost.createElement('p', 'i3d-note')
          mistStatusElement.setAttribute('aria-live', 'polite'),
            mistSectionElement.append(mistStatusElement),
            (mistStatusElement.textContent =
              '喷雾状态：' + deviceMistState(vector, editorHost.latestStates || editorHost.states).label)
        }
        editorHost.redrawDeviceMistSection()
      }
      if (editorHost.deviceKind === 'rangehood') {
        const rangehoodSectionElement = createConfigSection('吸风动画')
        editorHost.redrawRangehoodSection = () => {
          editorHost.resetConfigSectionContent(rangehoodSectionElement)
          const animationEnabledCheckbox = editorHost.createElement('input')
          ;(animationEnabledCheckbox.type = 'checkbox'),
            (animationEnabledCheckbox.checked = vector.animationEnabled !== false),
            animationEnabledCheckbox.addEventListener('change', () => {
              ;(vector.animationEnabled = animationEnabledCheckbox.checked),
                refreshEditorPreview(),
                editorHost.redrawRangehoodSection()
            }),
            createSettingRow(rangehoodSectionElement, '显示吸风动画', animationEnabledCheckbox)
          const rangehoodSourceOptions = deviceEntityCatalog(
            editorHost.entities,
            vector.deviceId,
            editorHost.latestStates || editorHost.states,
          )
            .filter((rangehoodCandidateProbe: any) =>
              fanSourceAllowed('run', rangehoodCandidateProbe, vector, vector.deviceId),
            )
            .map((rangehoodOptionEntry: any) => [
              rangehoodOptionEntry.entityId,
              rangehoodOptionEntry.name || '未命名实体',
            ])
          vector.animationEntityId &&
            !rangehoodSourceOptions.some(
              ([rangehoodOptionEntityId]: any) => rangehoodOptionEntityId === vector.animationEntityId,
            ) &&
            rangehoodSourceOptions.unshift([
              vector.animationEntityId,
              // 失效选项同样只印名字：`sensor.xxx` 对用户没有语义。
              (catalogEntityLabel(editorHost, vector.animationEntityId) || '已绑定实体') + '（当前不可用）',
            ]),
            createSelectRow(
              rangehoodSectionElement,
              '动画状态实体',
              [['', '不绑定'], ...rangehoodSourceOptions],
              vector.animationEntityId || '',
              (pickedAnimationEntityId: any) => {
                pickedAnimationEntityId
                  ? (vector.animationEntityId = pickedAnimationEntityId)
                  : delete vector.animationEntityId,
                  refreshEditorPreview(),
                  editorHost.redrawRangehoodSection()
              },
            ),
            rangehoodSectionElement.append(
              editorHost.createElement(
                'p',
                'i3d-note',
                '从已选附加功能中选择风机运行实体。HA 回报开启时吸风，关闭或不可用时停止；动画速度固定，照明不联动。',
              ),
            )
          const rangehoodStatusElement = editorHost.createElement('p', 'i3d-note')
          rangehoodStatusElement.setAttribute('aria-live', 'polite'),
            rangehoodSectionElement.append(rangehoodStatusElement),
            (rangehoodStatusElement.textContent =
              '吸风状态：' + rangehoodState(vector, editorHost.latestStates || editorHost.states).label)
        }
        editorHost.redrawRangehoodSection()
      }
      if (editorHost.deviceKind === 'fan')
        appendFanControlSection({
          editorHost,
          vector,
          itemEntityMetadata,
          createConfigSection,
          createSelectRow,
          createSettingRow,
          refreshEditorPreview,
          renderPanel,
        })
      // 开门器：与开窗器同一套装配方式，宿主是门模型、实体是 switch。
      if (editorHost.isDoorOpenerMode)
        currentContainer = renderDoorOpenerSection(
          {
            editorHost,
            createConfigSection,
            createConfigRow,
            createSelectRow,
            createNumberRow,
            refreshEditorPreview,
            renderPanel,
          },
          vector,
        )
      if (editorHost.isWindowOpenerMode)
        currentContainer = renderWindowOpenerSection(
          {
            editorHost,
            createConfigSection,
            createConfigRow,
            createSelectRow,
            createNumberRow,
            refreshEditorPreview,
            renderPanel,
          },
          vector,
        )
      if (editorHost.isCoverMode) {
        if (!matchedCurtainGroup) {
          const combineCurtainButton = editorHost.createButton('组合另一扇窗帘', () => openCurtainGroupDialog(vector))
          combineCurtainButton.disabled = !curtainGroupCandidates(editorHost.draftProperties.environment, vector.id)
            .length
          currentContainer.append(
            combineCurtainButton,
            editorHost.createElement(
              'p',
              'i3d-note',
              '选择同楼层另一扇窗帘；仅组合入口与弹窗，保留两层模型和设备绑定。',
            ),
          )
        }
        currentContainer = createConfigSection('帘布外观')
        const partnerCandidates = createConfigRow(currentContainer),
          curtainKindSelect = createSelectRow(
            partnerCandidates,
            '窗帘类型',
            [
              ['standard', '普通窗帘'],
              ['roller', '卷帘'],
              ['dream', '梦幻帘'],
            ],
            vector.coverKind,
            (pickedCurtainKind: any) => {
              vector.coverKind = ['dream', 'roller'].includes(pickedCurtainKind) ? pickedCurtainKind : 'standard'
              vector.coverKindOverride = true
              refreshEditorPreview()
              renderPanel()
            },
          )
        curtainKindSelect.disabled = false
        curtainKindSelect.title = ''
        const vacuumDeviceRowElement = createConfigRow(currentContainer),
          curtainFabricRowElement = editorHost.sceneMetadata.floors
            .find((pickedCurtainFabric: any) => pickedCurtainFabric.id === vector.floorId)
            ?.curtains?.find((vacuumEntityProbe: any) => vacuumEntityProbe.id === vector.modelId),
          curtainFabricSelect = createSelectRow(
            vacuumDeviceRowElement,
            '帘布类型',
            [
              ['cloth', '布帘'],
              ['sheer', '纱帘'],
            ],
            vector.curtainFabricOverride === true
              ? vector.curtainFabric
              : curtainFabricRowElement?.curtainFabric || vector.curtainFabric,
            (mapEntityProbe: any) => {
              vector.curtainFabric = mapEntityProbe === 'sheer' ? 'sheer' : 'cloth'
              vector.curtainFabricOverride = true
              refreshEditorPreview()
            },
          )
        curtainFabricSelect.title = '仅修改当前3D交互的帘布，不改变户型模型或2D导图'
        const coverKind =
          vector.coverKindOverride === true
            ? vector.coverKind
            : curtainFabricRowElement?.curtainForm === 'roller'
              ? 'roller'
              : vector.coverKind
        curtainKindSelect.value = coverKind
        const isRollerCover = coverKind === 'roller'
        if (
          (!isRollerCover &&
            curtainFabricRowElement?.curtainTrack &&
            curtainFabricRowElement.curtainTrack !== 'straight' &&
            currentContainer.append(
              editorHost.createElement(
                'p',
                'i3d-note',
                (curtainFabricRowElement.curtainTrack === 'u' ? 'U' : 'L') + ' 型轨道，尺寸和合拢位置继承户型模型。',
              ),
            ),
          isRollerCover &&
            currentContainer.append(
              editorHost.createElement('p', 'i3d-note', '卷帘垂直升降，0% 完全放下、100% 完全卷起；控制沿用普通窗帘。'),
            ),
          isRollerCover ||
            createSelectRow(
              vacuumDeviceRowElement,
              '开合方向',
              [
                ['auto', '继承模型'],
                ['left', '向左收拢'],
                ['right', '向右收拢'],
                ['split', '双向收拢'],
              ],
              vector.coverDirection,
              (deviceEntityOption: any) => {
                vector.coverDirection = ['left', 'right', 'split'].includes(deviceEntityOption)
                  ? deviceEntityOption
                  : 'auto'
                refreshEditorPreview()
              },
            ),
          vector.entityId)
        )
          currentContainer.append(
            editorHost.createElement('p', 'i3d-note', '开合状态跟随绑定实体；解除绑定后恢复预设的展示状态。'),
          )
        else {
          const unboundPositionOptions = [
            ['0', '关闭'],
            ['50', '半开'],
            ['100', '全开'],
          ]
          ;[0, 50, 100].includes(vector.unboundPosition) ||
            unboundPositionOptions.push([String(vector.unboundPosition), '打开 ' + vector.unboundPosition + '%'])
          createSelectRow(
            currentContainer,
            '未绑定时显示',
            unboundPositionOptions,
            String(vector.unboundPosition),
            (pickedUnboundPosition: any) => {
              ;(vector.unboundPosition = Number(pickedUnboundPosition)), refreshEditorPreview()
            },
          )
          currentContainer.append(
            editorHost.createElement('p', 'i3d-note', '仅设置 3D 帘布的展示状态；绑定实体后自动跟随实际开合。'),
          )
        }
      }
      if (editorHost.isVacuumMode) {
        const vacuumTraceStatusByEntity: Map<string, any> =
            editorHost.vacuumTraceStatusByEntity instanceof Map
              ? editorHost.vacuumTraceStatusByEntity
              : (editorHost.vacuumTraceStatusByEntity = new Map()),
          vacuumEntries = editorHost.draftProperties.devices?.vacuums || [],
          mainVacuumPlatform = editorHost.entities.find(
            (vacuumEntityProbe: any) => vacuumEntityProbe.entityId === vector.entityId,
          )?.platform,
          mapVacuumPlatform = editorHost.entities.find(
            (vacuumEntityProbe: any) => vacuumEntityProbe.entityId === vector.map?.entityId,
          )?.platform,
          confirmVacuumPrimaryChange = (proceed: () => void, message: string) => {
            const confirmDialogElement = editorHost.createElement('dialog', 'settings-dialog i3d-add-dialog'),
              closeConfirmDialog = () => {
                confirmDialogElement.close()
                confirmDialogElement.remove()
              },
              confirmButtonElement = editorHost.createButton('确定更换', () => {
                closeConfirmDialog()
                !editorHost.isDisposed &&
                  editorHost.isAccessAllowed &&
                  editorHost.getItemList().includes(vector) &&
                  proceed()
              }),
              cancelButtonElement = editorHost.createButton('取消', closeConfirmDialog),
              confirmBodyElement = editorHost.createElement('p', 'i3d-add-dialog-body', message)
            confirmDialogElement.append(confirmBodyElement, cancelButtonElement, confirmButtonElement)
            confirmDialogElement.addEventListener('cancel', (confirmCancelEvent: any) => {
              confirmCancelEvent.preventDefault(), closeConfirmDialog()
            })
            editorHost.panelElement.append(confirmDialogElement)
            confirmDialogElement.showModal()
          }
        let refreshVacuumMapNote = () => {}
        const vacuumDeviceButton = editorHost.createButton(
          vector.deviceName || '选择扫地机设备',
          () => void openItemPicker('vacuum', vacuumDeviceButton),
        )
        vacuumDeviceButton.className = 'i3d-picker-button'
        createSettingRow(currentContainer, '绑定设备', vacuumDeviceButton)
        const cachedDeviceEntry = editorHost.map.get(vector.deviceId) || {
          entities: editorHost.entities.filter(
            (vacuumShortcutProbe: any) =>
              /^vacuum\./.test(vacuumShortcutProbe.entityId) &&
              (vacuumShortcutProbe.deviceId === vector.deviceId || vacuumShortcutProbe.entityId === vector.deviceId),
          ),
          maps: editorHost.entities.filter(
            (shortcutEntityProbe: any) =>
              /^(camera|image)\./.test(shortcutEntityProbe.entityId) &&
              shortcutEntityProbe.deviceId === vector.deviceId,
          ),
        }
        cachedDeviceEntry?.entities.length > 1
          ? createSelectRow(
              currentContainer,
              '扫地机主实体',
              [
                ['', '请选择主实体'],
                ...cachedDeviceEntry.entities.map((vacuumEntityOption: any) => [
                  vacuumEntityOption.entityId,
                  vacuumEntityOption.name || '未命名实体',
                ]),
              ],
              vector.entityId,
              (pickedMainEntity: any) => {
                changePopupPrimary(
                  vector,
                  { deviceId: vector.deviceId, entityId: pickedMainEntity },
                  editorHost.entities,
                  confirmVacuumPrimaryChange,
                  () => {
                    ;(vector.entityId = pickedMainEntity), refreshEditorPreview(), renderPanel()
                  },
                )
              },
            )
          : vector.entityId &&
            currentContainer.append(
              editorHost.createElement(
                'p',
                'i3d-note',
                '已识别：' + (catalogEntityLabel(editorHost, vector.entityId) || '已绑定实体'),
              ),
            )
        currentContainer = createConfigSection('地图与移动')
        const followOffsetInput = editorHost.createElement('input')
        Object.assign(followOffsetInput, {
          type: 'number',
          min: '0',
          max: '300',
          step: '1',
          value: String(editorHost.draftProperties.navigation?.followOffset ?? 16),
          title: '所有扫地机共用此标签偏移',
        })
        followOffsetInput.addEventListener('change', () => {
          if (!editorHost.isAccessAllowed || editorHost.isDisposed) return
          const typedOffsetValue = followOffsetInput.value.trim() === '' ? NaN : Number(followOffsetInput.value)
          Number.isFinite(typedOffsetValue) &&
            ((editorHost.draftProperties.navigation = {
              ...editorHost.draftProperties.navigation,
              followOffset: Math.max(0, Math.min(300, typedOffsetValue)),
            }),
            refreshEditorPreview()),
            (followOffsetInput.value = String(editorHost.draftProperties.navigation?.followOffset ?? 16))
        })
        createSettingRow(currentContainer, '跟随标签上移（px）', followOffsetInput)
        for (const [vacuumToggleKey, vacuumToggleLabel] of [
          ['motionEnabled', '跟随真实位置移动'],
          ['funMessages', '工作时显示趣味短句'],
        ]) {
          const vacuumToggleCheckbox = editorHost.createElement('input')
          Object.assign(vacuumToggleCheckbox, {
            type: 'checkbox',
            checked: vector[vacuumToggleKey] !== false,
          })
          vacuumToggleCheckbox.addEventListener('change', () => {
            ;(vector[vacuumToggleKey] = vacuumToggleCheckbox.checked), refreshEditorPreview(), refreshVacuumMapNote()
          })
          createSettingRow(currentContainer, vacuumToggleLabel, vacuumToggleCheckbox)
        }
        if (mainVacuumPlatform === 'roborock') {
          const roborockPollingCheckbox = editorHost.createElement('input')
          Object.assign(roborockPollingCheckbox, {
            type: 'checkbox',
            checked: vector.roborockPolling === true,
          })
          roborockPollingCheckbox.addEventListener('change', () => {
            ;(vector.roborockPolling = roborockPollingCheckbox.checked), refreshEditorPreview(), refreshVacuumMapNote()
          })
          createSettingRow(currentContainer, '低频云端查询，约每 8～10 秒更新', roborockPollingCheckbox)
        }
        const changeVacuumMap = (pickedMapEntityId: any) => {
          if (vector.map?.entityId === pickedMapEntityId) return
          vector.map = { ...vector.map, entityId: pickedMapEntityId }
          delete vector.map.sourceMapId
          vacuumTraceStatusByEntity.delete(pickedMapEntityId)
          refreshEditorPreview()
          renderPanel()
        }
        cachedDeviceEntry?.maps.length > 1 &&
          createSelectRow(
            currentContainer,
            '已识别的地图',
            [
              ['', '请选择地图'],
              ...cachedDeviceEntry.maps.map((mapOptionEntry: any) => [
                mapOptionEntry.entityId,
                mapOptionEntry.name || '未命名地图',
              ]),
            ],
            vector.map?.entityId || '',
            (pickedMapEntityId: any) => changeVacuumMap(pickedMapEntityId),
          )
        const mapPickerButton = editorHost.createButton(
          catalogEntityLabel(editorHost, vector.map?.entityId) || '选择扫地机地图',
          async () => {
            const mapPickerGeneration = ++editorHost.pickerGeneration
            try {
              editorHost.pickerHandle = await editorHost.pickers.entity({
                trigger: mapPickerButton,
                deviceKind: 'vacuum-map',
                current: vector.map?.entityId || '',
                onSelect(pickedMapEntity: any) {
                  editorHost.isDisposed ||
                    !editorHost.isAccessAllowed ||
                    mapPickerGeneration !== editorHost.pickerGeneration ||
                    !editorHost.getItemList().includes(vector) ||
                    changeVacuumMap(pickedMapEntity)
                },
              })
            } catch (mapPickerError: any) {
              editorHost.errorMessageElement.textContent = mapPickerError.message
            }
          },
        )
        mapPickerButton.className = 'i3d-picker-button'
        createSettingRow(currentContainer, '地图来源', mapPickerButton)
        const traceOnlyCheckbox = editorHost.createElement('input')
        Object.assign(traceOnlyCheckbox, {
          type: 'checkbox',
          checked: vector.map?.traceOnly === true,
        })
        traceOnlyCheckbox.addEventListener('change', () => {
          ;(vector.map = { ...vector.map, traceOnly: traceOnlyCheckbox.checked }),
            vacuumTraceStatusByEntity.delete(vector.map?.entityId),
            refreshEditorPreview(),
            refreshVacuumMapNote()
        })
        createSettingRow(currentContainer, '仅显示清扫轨迹（透明底）', traceOnlyCheckbox)
        const vacuumMotionNoteElement = editorHost.createElement('p', 'i3d-note'),
          vacuumTraceNoteElement = editorHost.createElement('p', 'i3d-note')
        vacuumMotionNoteElement.setAttribute('aria-live', 'polite')
        vacuumTraceNoteElement.setAttribute('aria-live', 'polite')
        currentContainer.append(vacuumMotionNoteElement, vacuumTraceNoteElement)
        refreshVacuumMapNote = () => {
          const mapEntityId = String(vector.map?.entityId || ''),
            mapState =
              editorHost.latestStates == null
                ? editorHost.states?.get?.(vector.map?.entityId)
                : editorHost.latestStates[vector.map?.entityId],
            mapAttributes = vacuumMapAttributes(mapState),
            capability = vacuumMapCapability({ ...vector, mapPlatform: mapVacuumPlatform }, mapState)
          vector.motionEnabled === false
            ? (vacuumMotionNoteElement.textContent = '已关闭位置跟随。')
            : capability.standard &&
                vacuumMapAvailable(mapState) &&
                (mapAttributes.vacuum_position || mapAttributes.robot_position)
              ? (vacuumMotionNoteElement.textContent = '已支持实时跟随（标准坐标）。')
              : capability.ecovacs
                ? (vacuumMotionNoteElement.textContent = '已支持实时跟随（科沃斯矢量图自动解析）。')
                : mainVacuumPlatform === 'roborock'
                  ? (vacuumMotionNoteElement.textContent = roborockFloorAmbiguous(vector, vacuumEntries)
                      ? '同一台石头扫地机已在多个楼层开启低频查询，位置服务无法识别当前地图，已暂停跟随。'
                      : `支持低频跟随（石头云端接口，约每 10 秒更新）。${vector.roborockPolling === true ? '工作或回充时查询。' : '查询开关默认关闭。'} 部分型号未提供位置服务。`)
                  : capability.standard || mapAttributes.calibration_points === null
                    ? (vacuumMotionNoteElement.textContent = '等待地图校准或扫地机上报位置。')
                    : (vacuumMotionNoteElement.textContent = mapEntityId
                        ? '当前地图实体未提供实时坐标，仅支持显示底图。'
                        : '选择地图来源后可查看位置跟随能力。')
          vacuumTraceNoteElement.hidden = vector.map?.traceOnly !== true && !capability.roborock
          vacuumTraceNoteElement.textContent = capability.roborock
            ? '在 HA「设置 → 设备与服务 → Roborock → 配置」关闭背景、房间、墙体、基站和扫地机，勾选 Path 和 Mop Path。底图对齐时可暂时在 HA 打开房间和墙体。'
            : vacuumTraceStatusByEntity.get(mapEntityId) === false
              ? '当前未取得可用轨迹，显示原始地图。'
              : capability.dreame
                ? '自动绘制扫地、拖地和扫拖轨迹。轨迹接口不可用时显示原始地图。'
                : capability.ecovacs
                  ? '自动从科沃斯矢量图提取轨迹，扫地和拖地使用同一种线条。'
                  : '未识别到可自动提取的轨迹，显示原始地图。'
        }
        editorHost.refreshVacuumMapStatus = refreshVacuumMapNote
        refreshVacuumMapNote()
        const alignMapButton = editorHost.createButton('应用底图对齐', () => {
          const mapEntityState =
              editorHost.latestStates === null
                ? editorHost.states?.get?.(vector.map?.entityId)
                : editorHost.latestStates[vector.map?.entityId],
            itemEntityState =
              editorHost.latestStates === null
                ? editorHost.states?.get?.(vector.entityId)
                : editorHost.latestStates[vector.entityId],
            mapIdentity = vacuumMapIdentity(mapEntityState, itemEntityState),
            editableItemForMapEditor = {
              ...vector,
              map: {
                ...vector.map,
              },
            }
          mapIdentity
            ? (editableItemForMapEditor.map.sourceMapId = mapIdentity)
            : delete editableItemForMapEditor.map.sourceMapId
          editorHost.subEditorHandle = openVacuumMapEditor({
            item: editableItemForMapEditor,
            floor: editorHost.sceneMetadata.floors.find((mapFloorProbe: any) => mapFloorProbe.id === vector.floorId),
            getMapState: () =>
              editorHost.latestStates === null
                ? editorHost.states?.get?.(vector.map?.entityId)
                : editorHost.latestStates[vector.map?.entityId],
            getVacuumState: () =>
              editorHost.latestStates === null
                ? editorHost.states?.get?.(vector.entityId)
                : editorHost.latestStates[vector.entityId],
            onSave(savedMapRecord: any) {
              !editorHost.isDisposed &&
                editorHost.isAccessAllowed &&
                editorHost.getItemList().includes(vector) &&
                ((vector.map = savedMapRecord.map), refreshEditorPreview(), renderPanel())
            },
          })
        })
        currentContainer.append(alignMapButton)
      }
      const appendMediaDeviceSettings = () => {
        if (!editorHost.isMediaDeviceMode) return
        const mediaProfile = mediaDeviceProfile(editorHost.deviceKind) || mediaDeviceProfile('television')!
        const powerEntityButton = editorHost.createButton(
          catalogEntityLabel(editorHost, vector.powerEntityId) || (vector.powerEntityId ? '已绑定实体' : '不单独绑定'),
          () => void openItemPicker('powerEntity', powerEntityButton),
        )
        powerEntityButton.className = 'i3d-picker-button'
        createSettingRow(currentContainer, mediaProfile.label + '电源实体（可选）', powerEntityButton)
        currentContainer.append(
          editorHost.createElement('p', 'i3d-note', '可绑定能提供开关状态的实体；不单独绑定电源时跟随媒体播放器状态。'),
        )
        mediaProfile.screen
          ? (currentContainer.append(
              editorHost.createElement(
                'p',
                'i3d-note',
                '电视开启时优先显示可用节目封面，没有封面时显示自定义图片；未上传图片则显示当前播放状态，关闭时显示深色玻璃。',
              ),
            ),
            renderDeviceScreenImageSection(
              '电视自定义图片',
              '电视自定义图片',
              '上传电视自定义图片',
              '无封面时的图片',
              '支持 PNG、JPG/JPEG、WebP、SVG、GIF、BMP、TIFF、AVIF、HEIC/HEIF 和 ICO。动图使用第一帧；图片保持原比例。删除后恢复默认显示，保存配置后生效。',
            ))
          : currentContainer.append(
              editorHost.createElement('p', 'i3d-note', '开机显示指示灯，关机隐藏；媒体内容仅在弹窗中显示。'),
            )
      }
      appendMediaDeviceSettings()
      if (
        (editorHost.isNasMode &&
          currentContainer.append(
            editorHost.createElement(
              'p',
              'i3d-note',
              vector.statusSource
                ? '已选择 NAS 自身状态数据作为呼吸灯依据。安全状态只用于告警。'
                : '请先选择 NAS 数据来源，缺少 CPU 等个别指标也可绑定。',
            ),
          ),
        !matchedCurtainGroup)
      ) {
        currentContainer = createConfigSection('交互行为')
        createSelectRow(
          currentContainer,
          editorHost.deviceKind === 'smallcar' ? '点击标签或模型' : '点击' + editorHost.kindLabel,
          // 车辆：标签与车模共用同一设置，多一个「不响应点击」的空档。
          editorHost.deviceKind === 'smallcar'
            ? [
                ['none', '不响应点击'],
                ['focus', '仅聚焦'],
                ['panel', '仅显示弹窗'],
                ['focus-panel', '聚焦并显示弹窗'],
              ]
            : bindingContainer && !vector.entityId
              ? [['focus', '聚焦并显示控制']]
              : editorHost.isAirerMode
                ? [
                    ['focus', '聚焦并显示控制'],
                    ['panel', '仅显示控制'],
                  ]
                : editorHost.isSpeakerMode
                  ? [
                      ['focus-panel', '聚焦并显示控制'],
                      ['panel', '仅显示控制'],
                      ['focus', '仅聚焦'],
                    ]
                  : editorHost.isMediaDeviceMode
                    ? mediaClickActionOptions(editorHost.deviceKind)
                    : editorHost.usesStatusPanel
                      ? [
                          ['focus-panel', editorHost.isGenericDeviceMode ? '聚焦并显示弹窗' : '聚焦并显示状态'],
                          ['panel', editorHost.isGenericDeviceMode ? '仅显示弹窗' : '仅显示状态'],
                          ['focus', '仅聚焦'],
                        ]
                      : editorHost.isCoverMode
                        ? [
                            ['focus', '聚焦并显示控制'],
                            ['panel', '仅显示控制'],
                            ['turn-on-focus', '开合窗帘（打开时聚焦）'],
                            ['turn-on', '仅开合窗帘'],
                            ['turn-on-panel', '开合窗帘（打开时显示控制）'],
                          ]
                        : editorHost.isClimateMode
                          ? [
                              ['focus', '聚焦并显示控制'],
                              ['turn-on-focus', '开关' + editorHost.kindLabel + '（开启时聚焦）'],
                              ['turn-on', '仅开关' + editorHost.kindLabel],
                              ['turn-on-panel', '开关' + editorHost.kindLabel + '（开启时显示控制）'],
                            ]
                          : [
                              ['focus', '聚焦并显示控制'],
                              ['turn-on-focus', '开关灯（开灯时聚焦）'],
                              ['turn-on', '仅开关灯'],
                              ['turn-on-panel', '开关灯（开灯时显示控制）'],
                            ],
          editorHost.deviceKind === 'smallcar' ? carClickAction(vector) : vector.clickAction,
          (pickedCoverClickAction: any) => {
            editorHost.deviceKind === 'smallcar'
              ? // 车辆：`interactionEnabled` 是开关本身，`clickAction` 只在打开时生效。
                ((vector.interactionEnabled = pickedCoverClickAction !== 'none'),
                (vector.clickAction = pickedCoverClickAction))
              : (vector.clickAction = editorHost.normalizeClickAction(pickedCoverClickAction)),
              refreshEditorPreview()
          },
        )
        editorHost.deviceKind === 'smallcar'
          ? currentContainer.append(
              editorHost.createElement(
                'p',
                'i3d-note',
                '顶部状态标签和车辆模型共用此设置。聚焦时隐藏所有车辆的状态及胎压标签，退出后恢复。',
              ),
            )
          : editorHost.isCoverMode
            ? currentContainer.append(
                editorHost.createElement(
                  'p',
                  'i3d-note',
                  '开关类行为：完全关闭时打开，已打开或半开时关闭，运动中点击先停止。仅打开时执行所选聚焦或弹窗。',
                ),
              )
            : bindingContainer
              ? currentContainer.append(
                  editorHost.createElement(
                    'p',
                    'i3d-note',
                    vector.entityId
                      ? '开关行为只操作主实体；独立功能分别在弹窗内控制。'
                      : '未绑定主实体，点击入口打开各功能控制。',
                  ),
                )
              : !editorHost.isAirerMode &&
                (!editorHost.usesStatusPanel || editorHost.isMediaDeviceMode) &&
                currentContainer.append(
                  editorHost.createElement(
                    'p',
                    'i3d-note',
                    '开关类行为：已开启时直接关闭；已关闭时开启，并执行所选聚焦或弹窗。',
                  ),
                )
        // 逐灯「长按打开弹窗」+「长按时间（秒）」；非灯光由模块内部直接跳过。
        appendLightLongPressSettings({
          deviceKind: editorHost.deviceKind,
          createElement: (tag: string, className?: string, text?: string) =>
            editorHost.createElement(tag, className, text),
          createSettingRow,
          createNumberRow,
          container: currentContainer,
          vector,
          refreshEditorPreview,
        })
        const clickActionVisibilityRow = editorHost.createElement('div', 'i3d-button-visibility-row')
        currentContainer.append(clickActionVisibilityRow)
        const hiddenClickableCheckbox = editorHost.createElement('input')
        Object.assign(hiddenClickableCheckbox, {
          type: 'checkbox',
          checked: vector.hiddenClickable === true && vector.buttonHidden !== true,
        })
        hiddenClickableCheckbox.addEventListener('change', () => {
          ;(vector.hiddenClickable = hiddenClickableCheckbox.checked),
            hiddenClickableCheckbox.checked && ((vector.buttonHidden = false), (buttonHiddenCheckbox.checked = false)),
            refreshEditorPreview()
        })
        createSettingRow(clickActionVisibilityRow, '隐藏（可点击）', hiddenClickableCheckbox).parentElement.className +=
          ' i3d-hidden-clickable-setting'
        const buttonHiddenCheckbox = editorHost.createElement('input')
        Object.assign(buttonHiddenCheckbox, {
          type: 'checkbox',
          checked: vector.buttonHidden === true,
        })
        buttonHiddenCheckbox.addEventListener('change', () => {
          ;(vector.buttonHidden = buttonHiddenCheckbox.checked),
            buttonHiddenCheckbox.checked &&
              ((vector.hiddenClickable = false), (hiddenClickableCheckbox.checked = false)),
            refreshEditorPreview()
        })
        createSettingRow(clickActionVisibilityRow, '隐藏（不可点击）', buttonHiddenCheckbox).parentElement.className +=
          ' i3d-hidden-clickable-setting'
      }
      if (editorHost.deviceKind !== 'smallcar') {
        if (
          ((currentContainer = createConfigSection(editorHost.isVacuumMode ? '状态标签' : '按钮外观')),
          editorHost.isCoverMode)
        ) {
          const iconStateReversedCheckbox = editorHost.createElement('input')
          Object.assign(iconStateReversedCheckbox, {
            type: 'checkbox',
            checked: vector.iconStateReversed === true,
          })
          iconStateReversedCheckbox.addEventListener('change', () => {
            ;(vector.iconStateReversed = iconStateReversedCheckbox.checked), refreshEditorPreview()
          })
          createSettingRow(currentContainer, '图标状态反向', iconStateReversedCheckbox)
        }
        const itemAppearanceRowElement = createConfigRow(currentContainer)
        if (!editorHost.isVacuumMode) {
          const itemIconPickerButton = editorHost.createButton(
            '',
            () => void openItemPicker('icon', itemIconPickerButton),
          )
          itemIconPickerButton.className = 'i3d-picker-button i3d-icon-picker-button'
          const itemIconPreviewElement = editorHost.createElement('i')
          itemIconPreviewElement.setAttribute('aria-hidden', 'true')
          const memberBindingManageSectionElement = '/api/v1/icons/asset/' + vector.icon.replace(/^mdi:/, '') + '.svg'
          itemIconPreviewElement.style.maskImage = 'url("' + memberBindingManageSectionElement + '")'
          itemIconPreviewElement.style.webkitMaskImage = 'url("' + memberBindingManageSectionElement + '")'
          itemIconPickerButton.append(itemIconPreviewElement, editorHost.createElement('span', '', vector.icon))
          createSettingRow(itemAppearanceRowElement, '图标', itemIconPickerButton)
        }
        if (matchedCurtainGroup) {
          appendPopupPositionSection(deps, vector.id)
          createConfigSection('绑定管理', { collapsible: false, hideTitle: true }).append(
            editorHost.createElement('p', 'i3d-note', '删除此成员会自动解除组合，另一成员恢复原入口。'),
            removeItemButton,
          )
          editorHost.panelElement.append(editorHost.errorMessageElement)
          saveButtonElement.disabled = editorHost.isSaving || !editorHost.isAccessAllowed
          return
        }
        const coverSizeGridElement = editorHost.createElement('div', 'i3d-coordinate-grid i3d-size-grid'),
          coverSizeDetailsElement = editorHost.createElement('details')
        coverSizeDetailsElement.append(editorHost.createElement('summary', '', '更多尺寸设置'), coverSizeGridElement)
        currentContainer.append(coverSizeDetailsElement)
        const readHitSize = () =>
          Number.isFinite(vector.hitSize) && vector.hitSize > 0
            ? vector.hitSize
            : Math.max(DEFAULT_BUTTON_SIZE, vector.size)
        createSizeRow(
          itemAppearanceRowElement,
          editorHost.isVacuumMode ? '状态框缩放（%）' : '按钮大小（px）',

          () => (editorHost.isVacuumMode ? Math.round((vector.size / DEFAULT_BUTTON_SIZE) * 100) : vector.size),
          (pickedSizeValue: any) => {
            vector.size = editorHost.isVacuumMode ? (pickedSizeValue / 100) * DEFAULT_BUTTON_SIZE : pickedSizeValue
            !editorHost.isVacuumMode && syncLinkedIconSize(vector, vector.size)
            hitSizeInputElement.value = String(Number(readHitSize().toPrecision(12)))
            refreshEditorPreview()
          },
        )

        editorHost.isVacuumMode &&
          createSizeRow(
            coverSizeGridElement,
            '文字大小（px）',
            () => vector.iconSize / 2,
            (pickedIconSizeValue: any) => {
              vector.iconSize = pickedIconSizeValue * 2
              refreshEditorPreview()
            },
          )
        const hitSizeInputElement = createSizeRow(
          coverSizeGridElement,
          '触控范围（px）',
          readHitSize,
          (pickedHitSizeValue: any) => {
            vector.hitSize = pickedHitSizeValue
            refreshEditorPreview()
          },
        )
        editorHost.isVacuumMode &&
          appendBackgroundOpacityControl(currentContainer, vector, 'backgroundOpacity', refreshEditorPreview)
      }
      if (editorHost.usesModelBinding) {
        currentContainer = createConfigSection(
          editorHost.isVacuumMode || editorHost.deviceKind === 'smallcar' ? '标签位置' : '按钮位置',
        )
        const modelBindingEntry = editorHost.sceneMetadata.floors
            .find((modelBindingFloorProbe: any) => modelBindingFloorProbe.id === vector.floorId)
            ?.[editorHost.collectionKey]?.find(
              (modelBindingModelProbe: any) => modelBindingModelProbe.id === vector.modelId,
            ),
          coverPositionGridElement = editorHost.createElement('div', 'i3d-coordinate-grid i3d-height-grid')
        currentContainer.append(coverPositionGridElement)
        const resetPositionButton = editorHost.createButton('恢复跟随模型', () => {
          delete vector.x
          delete vector.y
          delete vector.height
          delete vector.heightOffset
          refreshEditorPreview()
          renderPanel()
        })
        resetPositionButton.disabled = !['x', 'y', 'height', 'heightOffset'].some((positionKeyProbe) =>
          Number.isFinite(vector[positionKeyProbe]),
        )
        markerHeightControls(vector, {
          model: Boolean(modelBindingEntry),
          anchor: Number(modelBindingEntry?.height) || 0,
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
            coverPositionGridElement.append(row)
          },
          number: (title, value, min, max, onChange) =>
            createNumberRow(coverPositionGridElement, title, value, min, max, 0.1, (next: any) => {
              onChange(next)
              refreshEditorPreview()
              resetPositionButton.disabled = false
            }),
          refresh: () => {
            refreshEditorPreview()
            renderPanel()
          },
        })
        for (const [
          coverCoordinateLabel,
          coverCoordinateMin,
          coverCoordinateMax,
          coverCoordinateStep,
          coordinateValue,
        ] of [
          ['x', '位置 X', -1000000, 1000000, 1],
          ['y', '位置 Y', -1000000, 1000000, 1],
        ] as [string, string, number, number, number][]) {
          const coordinateNumericValue = Number.isFinite(vector[coverCoordinateLabel])
            ? vector[coverCoordinateLabel]
            : editorHost.deviceKind === 'smallcar' && coverCoordinateLabel !== 'height'
              ? 0
              : editorHost.isVacuumMode && coverCoordinateLabel === 'height'
                ? (Number(modelBindingEntry?.elevation) || 0) + (Number(modelBindingEntry?.height) || 0.85) + 0.25
                : Number.isFinite(modelBindingEntry?.[coverCoordinateLabel])
                  ? modelBindingEntry[coverCoordinateLabel]
                  : 0
          createNumberRow(
            coverPositionGridElement,
            editorHost.deviceKind === 'smallcar' && coverCoordinateLabel !== 'height'
              ? '相对汽车偏移 ' + coverCoordinateLabel.toUpperCase()
              : editorHost.isVacuumMode && coverCoordinateLabel === 'height'
                ? '离地高度（米）'
                : coverCoordinateMin,
            coordinateNumericValue,
            coverCoordinateMax,
            coverCoordinateStep,
            coordinateValue,
            (pickedMeterIconSizeValue: any) => {
              vector[coverCoordinateLabel] = pickedMeterIconSizeValue
              resetPositionButton.disabled = false
              refreshEditorPreview()
            },
          )
        }
        currentContainer.append(resetPositionButton)
        const lightBatchSectionElement = editorHost.createElement(
            'section',
            'navigation-batch-section i3d-light-batch',
          ),
          batchTitleElement = editorHost.createElement('h4'),
          batchCountElement = editorHost.createElement('span')
        batchTitleElement.append(
          editorHost.createElement(
            'span',
            '',
            editorHost.deviceKind === 'smallcar' ? '卡片设置一键应用' : '图标设置一键应用',
          ),
          batchCountElement,
        )
        const lightBatchApplyButton = editorHost.createButton('一键应用到其他' + editorHost.kindLabel, () =>
          openCurtainGroupBatchApplyDialog(vector),
        )
        refreshBatchButtonsCell.current = () => {
          const lightChangeCount = listChangedFields(vector).length
          ;(batchCountElement.textContent = lightChangeCount + ' 项修改'),
            (lightBatchApplyButton.disabled =
              !editorHost.isAccessAllowed || editorHost.isCameraEditing || editorHost.isCameraCommandPending)
        }
        refreshBatchButtonsCell.current()
        lightBatchSectionElement.append(batchTitleElement, lightBatchApplyButton)
        currentContainer.append(lightBatchSectionElement)
      } else {
        currentContainer = createConfigSection('按钮位置')
        const lightPositionGridElement = editorHost.createElement('div', 'i3d-coordinate-grid')
        currentContainer.append(lightPositionGridElement)
        for (const lightPositionAxis of ['x', 'y'])
          createNumberRow(
            lightPositionGridElement,
            '位置 ' + lightPositionAxis.toUpperCase(),
            vector[lightPositionAxis],
            -1000000,
            1000000,
            1,
            (pickedLightX: any) => {
              vector[lightPositionAxis] = pickedLightX
              refreshEditorPreview()
            },
          )
        lightPositionGridElement.classList.add('i3d-height-grid')
        markerHeightControls(vector, {
          model: false,
          anchor: Number(vector.height) || 0,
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
            lightPositionGridElement.append(row)
          },
          number: (title, value, min, max, onChange) =>
            createNumberRow(lightPositionGridElement, title, value, min, max, 0.1, (next: any) => {
              onChange(next)
              refreshEditorPreview()
            }),
          refresh: () => {
            refreshEditorPreview()
            renderPanel()
          },
        })
        createNumberRow(
          currentContainer,
          '缓开缓灭（秒）',
          vector.fadeDuration,
          0,
          10,
          0.1,
          (pickedFadeDuration: any) => {
            ;(vector.fadeDuration = pickedFadeDuration), refreshEditorPreview()
          },
        )
        const lightEffectBatchSectionElement = editorHost.createElement(
            'section',
            'navigation-batch-section i3d-light-batch',
          ),
          effectBatchTitleElement = editorHost.createElement('h4'),
          effectBatchCountElement = editorHost.createElement('span')
        effectBatchTitleElement.append(
          editorHost.createElement('span', '', '灯光设置一键应用'),
          effectBatchCountElement,
        )
        const effectBatchApplyButton = editorHost.createButton('一键应用到其他灯光', () =>
          openCurtainGroupBatchApplyDialog(vector),
        )
        refreshBatchButtonsCell.current = () => {
          const effectChangeCount = listChangedFields(vector).length
          ;(effectBatchCountElement.textContent = effectChangeCount + ' 项修改'),
            (effectBatchApplyButton.disabled =
              !editorHost.isAccessAllowed ||
              editorHost.isCameraEditing ||
              editorHost.isCameraCommandPending ||
              editorHost.isRangeEditorOpen)
        }
        refreshBatchButtonsCell.current()
        lightEffectBatchSectionElement.append(effectBatchTitleElement, effectBatchApplyButton)
        currentContainer.append(lightEffectBatchSectionElement)
      }
      // 「弹窗位置」排在「聚焦视角」上面，调整顺序与聚焦设置保持固定相对位置。
      appendPopupPositionSection(deps, vector.id)
      if (editorHost.deviceKind !== 'smallcar')
        createFocusSection({
          editorHost,
          createConfigSection,
          createNumberRow,
          refreshEditorPreview,
          renderPanel,
          item: vector,
          itemId: vector.id,
        })
      // 「绑定管理」只有一个删除按钮：不参与折叠、也不渲染标题，直接留按钮。
      createConfigSection('绑定管理', { collapsible: false, hideTitle: true }).append(removeItemButton)
    } else
      currentContainer.append(
        editorHost.createElement('p', 'i3d-note', modelListHint(editorHost, addItemButton.length > 0)),
      )
  }
  if (
    (editorHost.panelElement.append(editorHost.errorMessageElement),
    (saveButtonElement.disabled =
      editorHost.isSaving ||
      !editorHost.isAccessAllowed ||
      editorHost.isCameraEditing ||
      editorHost.isCameraCommandPending),
    editorHost.isCameraEditing || editorHost.isCameraCommandPending)
  ) {
    for (const rangeLockedControl of editorHost.panelElement.querySelectorAll('input, select, button'))
      rangeLockedControl.closest('.i3d-focus-settings') || (rangeLockedControl.disabled = true)
  }
  if (editorHost.isRangeEditorOpen) {
    for (const rangeLockedControlElement of editorHost.panelElement.querySelectorAll('input, select, button'))
      rangeLockedControlElement.dataset.interaction3dRangeEditor !== 'true' &&
        (rangeLockedControlElement.disabled = true)
  }
}
