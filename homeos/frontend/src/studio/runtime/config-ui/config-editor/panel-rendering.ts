import { buttonIconSize } from '@/studio/bridge/presets'
import { extraTypes } from '../../climate/climate'
import { validCurtainGroups } from '../../cover/cover'
import { interaction3dPreviewSize, observeInteraction3dPreview } from '@/studio/bridge/presets'
import { requestInteraction3dAccess } from '@/studio/bridge/bridge'
import { carChargingMappingError } from '../../vehicle/vehicle'
import { createConfigurationFeedback } from '../configuration-feedback'
import {
  ensureItemCollections as ensureItemCollectionsCore,
  renderStatusRuleSection as renderStatusRuleSectionCore,
  renderCurtainGroupSection as renderCurtainGroupSectionCore,
  renderLightCombinationSection as renderLightCombinationSectionCore,
  renderExtraControlsSection as renderExtraControlsSectionCore,
  renderAirPurifierBindingSection as renderAirPurifierBindingSectionCore,
  renderVacuumShortcutPanel as renderVacuumShortcutPanelCore,
} from './rendering/panel-sections'
import { ensureInteraction3dSelectControls } from '../select-controls'
import { renderBoilerSection as renderBoilerSectionCore } from './rendering/boiler-section'
import { renderPanelImpl as renderPanelCore } from './rendering/panel-assembly'
import {
  openAddDialog as openAddDialogCore,
  openVacuumRoomPicker as openVacuumRoomPickerCore,
  openCurtainGroupDialog as openCurtainGroupDialogCore,
  openLightCombinationDialog as openLightCombinationDialogCore,
  openMetricsDialog as openMetricsDialogCore,
  openCurtainGroupBatchApplyDialog as openCurtainGroupBatchApplyDialogCore,
  openLabelBatchApplyDialog as openLabelBatchApplyDialogCore,
} from './rendering/panel-dialogs'
import {
  buildItemPayload as buildItemPayloadCore,
  listChangedFields as listChangedFieldsCore,
  switchEditorKind as switchEditorKindCore,
} from './rendering/panel-session'

export function attachEditorPanelRendering(editorHost: any) {
  /**
   * 「按功能分类折叠」当前展开的分区序号（同一时刻最多一个分区展开）。
   *
   * 面板每次重绘都会重建 DOM（换楼层 / 换条目 / 改类别），状态必须留在这里而不是节点上，
   * 否则点一下旁边的控件，展开的分区就被重新渲染回折叠态。
   * 序号按本次渲染里 `createConfigSection` 的创建顺序分配，同一分支重绘时稳定。
   * `undefined` = 还没选过（首次打开，全部收起），`0` = 当前没有任何分区展开。
   */
  let openConfigSectionKey: number | undefined
  let configSectionSerial = 0
  /**
   * 配置弹窗里的原生 `<select>` 统一换自绘下拉（见 `../select-controls`）。
   *
   * 用全应用共享的那一份（`ensureInteraction3dSelectControls`）：观察根在 `document.body`，
   * 面板在 `dialog.i3d-editor` 里，而「添加按钮 / 窗帘组合 / 设备分类 / 一键应用」等子弹窗
   * 直接挂在 body 上，只看宿主 dialog 会漏掉它们。共享实例不在这里 `dispose` —— 安防 /
   * 存在感应等编辑入口用的是同一份。`renderPanel` 结束时再对齐一次，避免首帧读到还没落定的
   * `select.value`。
   */
  const selectControls = ensureInteraction3dSelectControls()
  /**
   * 「一键应用」按钮重建器的**可变单元**（代理宿主的 `let refreshBatchButtons`）。
   *
   * 面板总装（`panel-assembly`）与吸尘器快捷面板（`panel-sections`）都会**重新赋值**它，
   * 宿主自己另有 3 处读写 —— 按值快照会把赋值留在切片局部、宿主看不到，所以两个域共用这一份
   * get/set 代理。对象本身在这里创建（只有 `.current` 被读时才碰到那个 `let`，不会撞 TDZ）。
   */
  const refreshBatchButtonsCell: { current: () => any } = {
    get current() {
      return refreshBatchButtons
    },
    set current(next: any) {
      refreshBatchButtons = next
    },
  }
  /**
   * 面板分区渲染的外部句柄（见 `rendering/panel-sections`）：上下文对象 `e` + 12 个兄弟函数
   * （6c 的 4 项 + 6d-2 新增 8 项；只被部分分区用到的那几项由各函数自行解构子集）。
   *
   * 这些兄弟都是本函数体内的**函数声明**（提升到函数体顶部；声明晚于本袋定义的那 6 个成员一律写成
   * 访问器，裸值简写 = 提前构造即 TDZ），放在函数体首行是为了让体内第一处调用也不撞 TDZ。
   */
  const panelSectionsDeps = () => ({
    editorHost,
    closeAddDialog,
    refreshEditorPreview,
    createSettingRow,
    renderPanel,
    createConfigSection,
    createConfigRow,
    createSelectRow,
    createNumberRow,
    createSizeRow,
    syncLinkedIconSize,
    openCurtainGroupBatchApplyDialog,
    openLabelBatchApplyDialog,
    get openLightCombinationDialog() {
      return openLightCombinationDialog
    },
    switchEditorKind,
    openAddDialog,
    get editorSession() {
      return editorSession
    },
    refreshBatchButtonsCell,
  })
  /** 条目集合规整（原 panel-rendering 直系声明，P4 搬进 `rendering/panel-sections`）。 */
  function ensureItemCollections() {
    return ensureItemCollectionsCore(panelSectionsDeps())
  }
  /** 状态规则分区渲染（同上）。 */
  function renderStatusRuleSection(statusSettingsSectionElement: any, statusItem: any, statusOptions: any = {}) {
    return renderStatusRuleSectionCore(panelSectionsDeps(), statusSettingsSectionElement, statusItem, statusOptions)
  }
  /** 幕布分组分区（同上）。 */
  function renderCurtainGroupSection(curtainGroup: any) {
    return renderCurtainGroupSectionCore(panelSectionsDeps(), curtainGroup)
  }
  /** 灯光组合分区（同上）。 */
  function renderLightCombinationSection(combination: any) {
    return renderLightCombinationSectionCore(panelSectionsDeps(), combination)
  }
  /** 附加控件分区（同上）。 */
  function renderExtraControlsSection() {
    return renderExtraControlsSectionCore(panelSectionsDeps())
  }
  /**
   * 采暖分区（取暖壁挂炉）。
   *
   * 传入 `renderPanel`：选完实体要重绘分段标题，而 `panelSectionsDeps` 里没有它
   * （它是面板总装的局部递归句柄）。
   */
  function renderBoilerSection() {
    return renderBoilerSectionCore({ ...panelSectionsDeps(), renderPanel })
  }
  /** 净化器绑定分区（同上）。 */
  function renderAirPurifierBindingSection(sizeFieldContainer: any, sizeFieldTarget: any, sizeFieldOptions: any) {
    return renderAirPurifierBindingSectionCore(
      panelSectionsDeps(),
      sizeFieldContainer,
      sizeFieldTarget,
      sizeFieldOptions,
    )
  }
  /** 吸尘器快捷模式面板（同上）。 */
  function renderVacuumShortcutPanel() {
    return renderVacuumShortcutPanelCore(panelSectionsDeps())
  }

  /**
   * 面板弹窗的外部句柄（见 `rendering/panel-dialogs`）：上下文对象 `e` + 13 个兄弟函数。
   * 7 条弹窗都无可变捕获（宿主 `let` 一个都不碰）；`editorSession` 是按引用注入的会话对象。
   */
  const panelDialogsDeps = () => ({
    editorHost,
    closeAddDialog,
    createSelectRow,
    refreshEditorPreview,
    renderPanel,
    listAddableModels,
    switchEditorKind,
    createSettingRow,
    closeAuxDialog,
    get editorSession() {
      return editorSession
    },
    get saveStatusElement() {
      return saveStatusElement
    },
    get buildEditableFieldList() {
      return buildEditableFieldList
    },
    buildItemPayload,
    listChangedFields,
  })
  /** 新增条目弹窗（原 panel-rendering 直系声明，P4 搬进 `rendering/panel-dialogs`）。 */
  function openAddDialog(addDialogTriggerEvent: any = undefined) {
    return openAddDialogCore(panelDialogsDeps(), addDialogTriggerEvent)
  }
  /** 吸尘器房间选择器（同上）。 */
  function openVacuumRoomPicker(roomPickerTriggerEvent: any) {
    return openVacuumRoomPickerCore(panelDialogsDeps(), roomPickerTriggerEvent)
  }
  /** 幕布分组弹窗（同上）。 */
  function openCurtainGroupDialog(onCancel: any) {
    return openCurtainGroupDialogCore(panelDialogsDeps(), onCancel)
  }
  /** 灯光组合弹窗（同上）。 */
  function openLightCombinationDialog(target: any, addToExisting = false) {
    return openLightCombinationDialogCore(panelDialogsDeps(), target, addToExisting)
  }
  /** 指标弹窗（同上）。 */
  function openMetricsDialog(metricsTargetEntry: any) {
    return openMetricsDialogCore(panelDialogsDeps(), metricsTargetEntry)
  }
  /** 「一键应用到其他」幕布分组批量弹窗（同上）。 */
  function openCurtainGroupBatchApplyDialog(sourceGroup: any, linkedFieldProbe = false) {
    return openCurtainGroupBatchApplyDialogCore(panelDialogsDeps(), sourceGroup, linkedFieldProbe)
  }
  /** 标签位批量弹窗（同上）。 */
  function openLabelBatchApplyDialog(sourceSection: any) {
    return openLabelBatchApplyDialogCore(panelDialogsDeps(), sourceSection)
  }

  /**
   * 编辑会话域的外部句柄（见 `rendering/panel-session`）：上下文对象 `e` + 两份**每实例一份**的
   * 会话状态（`editorSession` / `kindSessionsByKind`）+ 7 个兄弟函数。
   *
   * 这两份状态由宿主创建、按引用注入 —— 模块内只改字段（`editorSession.fieldDefs = …`）与
   * 增删改 Map 条目，不重新绑定，所以按对象引用传下去与闭包捕获等价。
   */
  const panelSessionDeps = () => ({
    editorHost,
    get editorSession() {
      return editorSession
    },
    get kindSessionsByKind() {
      return kindSessionsByKind
    },
    closeAddDialog,
    closeAuxDialog,
    ensureItemCollections,
    get buildEditableFieldList() {
      return buildEditableFieldList
    },
    renderPanel,
    refreshEditorPreview,
    openAddDialog,
  })
  /** 条目 → 可持久化形状（原 panel-rendering 直系声明，P4 搬进 `rendering/panel-session`）。 */
  function buildItemPayload(item: any) {
    return buildItemPayloadCore(panelSessionDeps(), item)
  }
  /** 与基线的字段差异（同上）。 */
  function listChangedFields(changedItem: any) {
    return listChangedFieldsCore(panelSessionDeps(), changedItem)
  }
  /** 切换设备种类的会话重建（同上；本身是 `async`，薄绑定只返回 Promise，不写成 `async`）。 */
  function switchEditorKind(nextDeviceKind: any, shouldOpenAddDialog = false, selection: any = null) {
    return switchEditorKindCore(panelSessionDeps(), nextDeviceKind, shouldOpenAddDialog, selection)
  }

  /**
   * 面板总装的外部句柄（见 `rendering/panel-assembly`）：上下文对象 `e` + 20 个兄弟函数 + 1 个可变单元。
   *
   * `refreshBatchButtonsCell` 用访问器代理到宿主的 `let refreshBatchButtons` —— 切片内会**重新赋值**它
   * （宿主另有 3 处读写），按快照解构注入会把赋值留在切片局部、宿主看不到，故走可变单元。
   */
  const panelAssemblyDeps = () => ({
    editorHost,
    refreshBatchButtonsCell,
    refreshEditorPreview,
    createConfigSection,
    createSelectRow,
    createSettingRow,
    closeAddDialog,
    createConfigRow,
    createNumberRow,
    switchEditorKind,
    createSizeRow,
    openCurtainGroupBatchApplyDialog,
    listChangedFields,
    renderVacuumShortcutPanel,
    renderExtraControlsSection,
    renderBoilerSection,
    renderLightCombinationSection,
    openLightCombinationDialog,
    get buildRuntimeProperties() {
      return buildRuntimeProperties
    },
    listAddableModels,
    openAddDialog,
    renderCurtainGroupSection,
    openMetricsDialog,
    renderAirPurifierBindingSection,
    openCurtainGroupDialog,
    syncLinkedIconSize,
    renderStatusRuleSection,
    get saveButtonElement() {
      return saveButtonElement
    },
  })
  let sidebarEnterKey = '',
    sidebarEnterTimer: number | null = null
  /** 切换设备分类 / 楼层后重绘右栏时补一次进场动画，避免生硬替换与闪烁。 */
  function playSidebarEnterIfCategoryChanged() {
    const nextKey = `${editorHost.deviceKind}|${editorHost.floorSelection || ''}|${editorHost.isVacuumShortcutMode ? 'shortcut' : ''}`
    if (nextKey === sidebarEnterKey) return
    sidebarEnterKey = nextKey
    const asideElement = editorHost.panelElement
    if (!asideElement?.classList) return
    if (sidebarEnterTimer !== null) window.clearTimeout(sidebarEnterTimer)
    asideElement.classList.remove('is-sidebar-enter')
    asideElement.getBoundingClientRect?.()
    asideElement.classList.add('is-sidebar-enter')
    sidebarEnterTimer = window.setTimeout(() => {
      sidebarEnterTimer = null
      asideElement.classList.remove('is-sidebar-enter')
    }, 220)
  }
  /** 面板总装（P4 搬进 `rendering/panel-assembly`，此处只转发句柄）。 */
  function renderPanel() {
    // 分区序号按「本次渲染」重新编号，折叠状态仍按序号携带到重绘后的新节点上。
    configSectionSerial = 0
    const renderResult = renderPanelCore(panelAssemblyDeps())
    syncConfigSectionOpenState()
    playSidebarEnterIfCategoryChanged()
    // 面板刚重绘完：新 select 先套壳再回灌状态（首帧的系统菜单不闪一下）。
    selectControls.refresh()
    return renderResult
  }
  function buildCurtainGroupOptions() {
    editorHost.draftProperties.environment?.curtainGroups &&
      (editorHost.draftProperties.environment.curtainGroups = validCurtainGroups(
        editorHost.draftProperties.environment,
      ))
  }
  ensureItemCollections()
  for (const normalizedBatchItem of [
    ...(editorHost.draftProperties.environment?.airConditioners || []),
    ...(editorHost.draftProperties.environment?.airers || []),
    ...(editorHost.draftProperties.environment?.fans || []),
    ...(editorHost.draftProperties.environment?.exhaustFans || []),
    ...(editorHost.draftProperties.environment?.airPurifiers || []),
    ...(editorHost.draftProperties.environment?.waterHeaters || []),
    ...(editorHost.draftProperties.environment?.heatingBoilers || []),
  ])
    normalizedBatchItem.extraControls = (normalizedBatchItem.extraControls || []).map(
      ({ label: batchControlLabel, ...batchControlRest }: any) => ({
        ...batchControlRest,
        type: extraTypes(batchControlRest.entityId)[0],
      }),
    )
  const buildEditableFieldList = () =>
    editorHost.deviceKind === 'smallcar'
      ? [
          ['cardWidth', '信息框宽度', 'px'],
          ['cardFontSize', '文字大小', 'px'],
          ['cardOpacity', '背景不透明度', '%'],
          ['buttonVisibility', '卡片显示', ''],
        ]
      : editorHost.usesModelBinding
        ? [
            ...(editorHost.isVacuumMode ? [] : [['icon', '图标', '']]),
            ['size', editorHost.isVacuumMode ? '状态框缩放' : '按钮大小', editorHost.isVacuumMode ? '%' : 'px'],

            ...(editorHost.isVacuumMode ? [['iconSize', '文字大小', 'px']] : []),
            ['hitSize', '点击范围', 'px'],
            ['buttonVisibility', '按钮显示', ''],
            ...(editorHost.isVacuumMode ? [['backgroundOpacity', '背景不透明度', '%']] : []),
            ...(editorHost.isVacuumShortcutMode
              ? [
                  ['fontSize', '文字大小', 'px'],
                  ['iconHidden', '隐藏图标', ''],
                  ['labelHidden', '隐藏名称', ''],
                ]
              : []),
          ]
        : [
            ['size', '按钮大小', 'px'],
            ['hitSize', '点击范围', 'px'],
            ['fadeDuration', '缓开缓灭', '秒'],
            // 灯光专属：这份清单同时决定「N 项修改」计数与「一键应用到其他灯光」的范围，
            // 漏掉它就会出现「下拉改了、计数不动、也同步不出去」。
            ...(editorHost.deviceKind === 'light'
              ? ([['temperatureFallback', '不支持调色温时', '']] as [string, string, string][])
              : []),
          ]
  const editorSession = {
    fieldDefs: buildEditableFieldList(),
    baselineItemsById: new Map(
      editorHost.getItemList().map((baselinedItem: any) => [baselinedItem.id, structuredClone(baselinedItem)]),
    ),
  }
  const kindSessionsByKind = new Map()
  let auxDialogElement: any = null,
    refreshBatchButtons = () => {}
  const syncPreviewSize = () => {
      // 借用会话里画面就是编辑器页的运行时（绝对定位铺满），不要再按比例去改容器尺寸。
      if (editorHost.isBorrowedPreview) return
      const previewSize = interaction3dPreviewSize(
        editorHost.component,
        editorHost.documentApi,
        editorHost.viewElement.clientWidth,
        editorHost.viewElement.clientHeight,
      )
      Object.assign(editorHost.aspectBoxElement.style, {
        width: previewSize.width + 'px',
        height: previewSize.height + 'px',
      })
    },
    resizeObserver = observeInteraction3dPreview(editorHost.viewElement, syncPreviewSize)
  const disposeEditor = () => {
      editorHost.isDisposed ||
        ((editorHost.isDisposed = true),
        closeAddDialog(),
        closeAuxDialog(),
        editorHost.subEditorHandle?.close(),
        resizeObserver.disconnect(),
        editorHost.pickerGeneration++,
        editorHost.pickerHandle?.close(),
        // 共享装饰器不在这里回收：安防 / 存在感应等入口用的是同一份，关掉本弹窗不该让它失效。
        // 关窗即销毁运行时（`keep: false`）：与一致，下次打开重新挂一份干净的。
        // 池里「保留 2 分钟再复用」会把 `viewport` 清空，而运行时不会再把自己接回去 ——
        // 复用出来的第二次打开只剩面板、没有 3D 画面，所以这里不走保留分支。
        editorHost.previewHandle ? editorHost.previewHandle.release({ keep: false }) : editorHost.editorRuntime?.(),
        editorHost.accessUnsubscribe?.(),
        configurationFeedback.dispose(),
        editorHost.previewHandle || editorHost.editorDialogElement.remove(),
        editorHost.element.remove(),
        document.dispatchEvent(new Event('hb-i3d-preview-scope')))
    },
    saveStatusElement = editorHost.createElement('span', 'i3d-save-status')
  saveStatusElement.setAttribute('role', 'status')
  // 保存反馈统一走状态机：脏状态按「属性快照 JSON」比较，退出前能拦住未保存的修改。
  const configurationFeedback = createConfigurationFeedback({
    read: () => editorHost.draftProperties,
    status: saveStatusElement,
    document,
    // 扫地机窗口是从「设备与地图」跳过来的子流程：上游在保存后要求用户回到上一窗口，
    // 不是笼统的「配置已应用」。
    savedMessage: editorHost.isVacuumShortcutMode
      ? '已应用到扫地机窗口，请返回并保存配置。'
      : '配置已应用，请保存仪表盘。',
  })
  editorHost.configurationFeedback = configurationFeedback
  const saveEditorConfiguration = async () => {
    if (
      editorHost.isSaving ||
      editorHost.isDisposed ||
      !editorHost.isAccessAllowed ||
      editorHost.isCameraEditing ||
      editorHost.isCameraCommandPending
    )
      return
    for (const carRecord of editorHost.draftProperties.devices?.cars || []) {
      if (!carRecord.chargingStates) continue
      const chargingMappingError = carChargingMappingError(carRecord.chargingStates)
      if (chargingMappingError) {
        const chargingErrorMessage = (carRecord.label || carRecord.deviceName || '汽车') + '：' + chargingMappingError
        editorHost.errorMessageElement.textContent = chargingErrorMessage
        configurationFeedback.failed(new Error(chargingErrorMessage))
        return
      }
    }
    const savedSnapshot = configurationFeedback.capture()
    ;(editorHost.isSaving = true),
      (saveButtonElement.disabled = true),
      (editorHost.errorMessageElement.textContent = '')
    try {
      if ((await requestInteraction3dAccess(), editorHost.isDisposed)) return
      await editorHost.onSaveConfig(savedSnapshot), editorHost.isDisposed || configurationFeedback.saved(savedSnapshot)
    } catch (saveError: any) {
      editorHost.isDisposed ||
        ((editorHost.errorMessageElement.textContent = saveError.message), configurationFeedback.failed(saveError))
    } finally {
      ;(editorHost.isSaving = false),
        editorHost.isDisposed ||
          (saveButtonElement.disabled =
            !editorHost.isAccessAllowed || editorHost.isCameraEditing || editorHost.isCameraCommandPending)
    }
  }
  const saveButtonElement = editorHost.createButton('保存配置', saveEditorConfiguration)
  ;(saveButtonElement.className = 'primary'),
    editorHost.headerElement.append(editorHost.createElement('strong', '', '3D ' + editorHost.editorKindTitle + '配置'))
  if (
    editorHost.isClimateMode ||
    editorHost.isCoverMode ||
    editorHost.isWindowOpenerMode ||
    editorHost.isTemperatureHumidityMode ||
    editorHost.isDeviceKind ||
    editorHost.isGenericDeviceMode ||
    editorHost.isVacuumMode ||
    editorHost.isVacuumShortcutMode
  ) {
    const showAllLabelsInput = editorHost.createElement('input')
    ;(showAllLabelsInput.type = 'checkbox'),
      (showAllLabelsInput.checked = editorHost.editingShowAllLabels === true),
      showAllLabelsInput.setAttribute('aria-label', '显示本类全部标签'),
      showAllLabelsInput.addEventListener('change', () => {
        if (editorHost.isDisposed || !editorHost.isAccessAllowed) return
        ;(editorHost.editingShowAllLabels = showAllLabelsInput.checked),
          editorHost.editorRuntime?.update(
            buildRuntimeProperties(),
            editorHost.isVacuumShortcutMode && editorHost.text
              ? 'vacuum-room:' + editorHost.vacuumId + ':' + editorHost.text
              : editorHost.describeGroupFieldValue(),
            {
              module: editorHost.deviceKind,
              vacuumId: editorHost.isVacuumShortcutMode ? editorHost.vacuumId : '',
              showAllLabels: editorHost.editingShowAllLabels === true,
            },
          )
      })
    const showAllLabelsToggleElement = editorHost.createElement('label', 'i3d-setting-toggle i3d-preview-label-toggle')
    showAllLabelsToggleElement.append(editorHost.createElement('span', '', '显示本类全部标签'), showAllLabelsInput),
      editorHost.headerElement.append(showAllLabelsToggleElement)
  }
  editorHost.headerElement.append(
    saveStatusElement,
    saveButtonElement,
    editorHost.createButton('退出', () => configurationFeedback.requestClose(disposeEditor, saveEditorConfiguration)),
  ),
    editorHost.bodyElement.append(editorHost.viewElement, editorHost.panelElement),
    editorHost.editorDialogElement.append(editorHost.headerElement, editorHost.bodyElement),
    editorHost.previewHandle || document.body.append(editorHost.editorDialogElement),
    editorHost.editorDialogElement.addEventListener('cancel', (editorCancelEvent: any) => {
      editorCancelEvent.preventDefault(), configurationFeedback.requestClose(disposeEditor, saveEditorConfiguration)
    })
  const buildRuntimeProperties = () => {
    const floorId =
        editorHost.isVacuumShortcutMode && editorHost.findVacuumModel()
          ? editorHost.findVacuumModel().floorId
          : editorHost.floorSelection,
      camera =
        editorHost.draftProperties.floorCameras?.[floorId] ||
        (floorId === editorHost.draftProperties.floorSelection ? editorHost.draftProperties.camera : null)
    return {
      ...editorHost.draftProperties,
      floorSelection: floorId,
      ...(camera === undefined
        ? {}
        : {
            camera: camera,
          }),
    }
  }
  function refreshEditorPreview(markChanged = true) {
    buildCurtainGroupOptions(),
      markChanged ? configurationFeedback.changed() : configurationFeedback.refresh(),
      editorHost.editorRuntime?.update(
        buildRuntimeProperties(),
        editorHost.isVacuumShortcutMode && editorHost.text
          ? 'vacuum-room:' + editorHost.vacuumId + ':' + editorHost.text
          : editorHost.describeGroupFieldValue(),
        {
          module: editorHost.deviceKind,
          vacuumId: editorHost.isVacuumShortcutMode ? editorHost.vacuumId : '',
          showAllLabels: editorHost.editingShowAllLabels === true,
        },
      ),
      refreshBatchButtons()
  }
  function createSettingRow(rowContainer: any, rowLabel: any, rowControl: any) {
    rowControl.name = 'i3d-' + editorHost.deviceKind + '-' + (editorHost.text || 'scene') + '-' + rowLabel
    const settingRowElement = editorHost.createElement(
      'label',
      rowControl.type === 'checkbox' ? 'i3d-setting-toggle' : '',
    )
    return (
      settingRowElement.append(editorHost.createElement('span', '', rowLabel), rowControl),
      rowContainer.append(settingRowElement),
      rowControl
    )
  }
  function createSelectRow(
    selectContainer: any,
    selectLabel: any,
    selectOptions: any,
    selectValue: any,
    onSelectChange: any,
  ) {
    const selectElement = editorHost.createElement('select')
    for (const [optionValueKey, optionLabelText] of selectOptions) {
      const optionElement = editorHost.createElement('option', '', optionLabelText)
      ;(optionElement.value = optionValueKey), selectElement.append(optionElement)
    }
    return (
      (selectElement.value = selectValue),
      selectElement.addEventListener('change', () => onSelectChange(selectElement.value)),
      createSettingRow(selectContainer, selectLabel, selectElement)
    )
  }
  function createNumberRow(
    numberFieldContainer: any,
    numberFieldLabel: any,
    numberFieldValue: any,
    numberFieldMin: any,
    numberFieldMax: any,
    numberFieldStep: any,
    onNumberFieldChange: any,
    numberInputMode = 'number',
    isCheckboxMode = false,
  ) {
    const endsWith = numberFieldLabel.endsWith('高度（米）'),
      formatNumberValue = (value: any) => (endsWith ? Number(value).toFixed(1) : String(value)),
      numberInputElement = editorHost.createElement('input')
    return (
      Object.assign(numberInputElement, {
        type: numberInputMode,
        min: String(numberFieldMin),
        max: String(numberFieldMax),
        step: String(endsWith ? 0.1 : numberFieldStep),
        value: formatNumberValue(numberFieldValue),
      }),
      isCheckboxMode &&
        numberInputMode === 'number' &&
        numberInputElement.addEventListener('input', () => {
          const typedInputValue = numberInputElement.value.trim() === '' ? NaN : Number(numberInputElement.value)
          !Number.isFinite(typedInputValue) ||
            typedInputValue < numberFieldMin ||
            typedInputValue > numberFieldMax ||
            typedInputValue === numberFieldValue ||
            ((numberFieldValue = typedInputValue), onNumberFieldChange(numberFieldValue))
        }),
      numberInputElement.addEventListener(numberInputMode === 'range' ? 'input' : 'change', () => {
        const committedInputValue = numberInputElement.value.trim() === '' ? NaN : Number(numberInputElement.value)
        if (!Number.isFinite(committedInputValue)) {
          numberInputElement.value = formatNumberValue(numberFieldValue)
          return
        }
        const hasNumericSupportedFeatures = numberFieldValue
        ;(numberFieldValue = Math.max(numberFieldMin, Math.min(numberFieldMax, committedInputValue))),
          endsWith && (numberFieldValue = Number(numberFieldValue.toFixed(1))),
          (numberInputElement.value = formatNumberValue(numberFieldValue)),
          (!isCheckboxMode || numberFieldValue !== hasNumericSupportedFeatures) && onNumberFieldChange(numberFieldValue)
      }),
      createSettingRow(numberFieldContainer, numberFieldLabel, numberInputElement)
    )
  }
  function createSizeRow(sizeRowContainer: any, sizeRowLabel: any, readSizeValue: any, onSizeValueChange: any) {
    const sizeInputElement = editorHost.createElement('input')
    return (
      Object.assign(sizeInputElement, {
        type: 'number',
        step: 'any',
        value: String(Number(readSizeValue().toPrecision(12))),
      }),
      sizeInputElement.addEventListener('change', () => {
        const typedSizeValue = sizeInputElement.value.trim() === '' ? NaN : Number(sizeInputElement.value)
        Number.isFinite(typedSizeValue) && typedSizeValue > 0
          ? ((sizeInputElement.value = String(typedSizeValue)), onSizeValueChange(typedSizeValue))
          : (sizeInputElement.value = String(readSizeValue()))
      }),
      createSettingRow(sizeRowContainer, sizeRowLabel, sizeInputElement)
    )
  }

  function syncLinkedIconSize(targetConfig: any, nextButtonSize: any) {
    const resolvedIconSize = buttonIconSize(nextButtonSize)
    targetConfig.iconSize = resolvedIconSize
    return resolvedIconSize
  }
  function listAddableModels() {
    // 去重必须看**整份**集合：`climate` 与 `bath-heater` 共用 `airConditioners`，
    // 只看当前类别的 `getItemList()` 会把另一类别已占用的模型误判成可添加。
    const boundItemList =
      typeof editorHost.getCollectionItemList === 'function'
        ? editorHost.getCollectionItemList()
        : editorHost.getItemList()
    return (editorHost.sceneMetadata?.floors || [])
      .filter((candidateFloorEntry: any) => candidateFloorEntry.id === editorHost.floorSelection)
      .flatMap((floorWithModels: any) =>
        (editorHost.usesModelBinding ? floorWithModels[editorHost.collectionKey] || [] : floorWithModels.groups || [])
          .filter(
            (modelInFloor: any) =>
              !boundItemList.some(
                (existingModelItem: any) =>
                  existingModelItem.floorId === floorWithModels.id &&
                  existingModelItem[editorHost.modelIdKey] === modelInFloor.id,
              ),
          )
          .map((addableModel: any) => ({
            floor: floorWithModels,
            group: addableModel,
            key: JSON.stringify([floorWithModels.id, addableModel.id]),
          })),
      )
  }
  function closeAuxDialog() {
    auxDialogElement?.close(), auxDialogElement?.remove(), (auxDialogElement = null)
  }
  function closeAddDialog() {
    editorHost.addDialogState &&
      (editorHost.pickerGeneration++, editorHost.pickerHandle?.close(), (editorHost.pickerHandle = null)),
      editorHost.addDialogState?.close(),
      editorHost.addDialogState?.remove(),
      (editorHost.addDialogState = null)
  }
  /**
   * 面板分区（功能分类）。
   *
   * 默认是「菜单式」折叠分区：标题整行可点、带展开箭头，同一面板**最多一个**分区展开，
   * 首次打开时全部收起。`{ collapsible: false }` 用于「配置范围」「绑定管理」与「聚焦视角」
   * 这类常驻分区 —— 前者是换楼层 / 换条目的唯一入口，后者是唯一的删除出口，聚焦视角则是
   * 相机操作要随时可点，收起来就没法操作了。
   * 再给 `{ hideTitle: true }` 就不渲染标题：「绑定管理」这类分区只有一个删除按钮，标题纯属噪声。
   *
   * 收起时只藏内容、保留标题：`is-collapsed` 由样式表按 `:not(标题)` 处理，所以调用方照旧
   * 往返回的 `<section>` 里 append 行控件即可，不需要额外的 body 包裹层。
   */
  function createConfigSection(sectionTitle: any, sectionOptions: any = {}) {
    const configSectionElement = editorHost.createElement('section', 'i3d-config-section')
    if (sectionOptions.collapsible === false) {
      // 无标题分区：靠 `.i3d-untitled-section` 自己撑出与相邻分区的分隔线 / 上间距。
      sectionOptions.hideTitle
        ? configSectionElement.classList.add('i3d-untitled-section')
        : configSectionElement.append(editorHost.createElement('h4', '', sectionTitle))
    } else {
      const sectionKey = ++configSectionSerial,
        sectionToggleElement = editorHost.createElement('h4', 'i3d-collapsible-section-toggle', sectionTitle)
      configSectionElement.classList.add('i3d-collapsible-section', 'is-collapsed')
      configSectionElement.dataset.i3dConfigSectionKey = String(sectionKey)
      sectionToggleElement.setAttribute('role', 'button')
      sectionToggleElement.setAttribute('tabindex', '0')
      sectionToggleElement.setAttribute('aria-expanded', 'false')
      const toggleSection = () => {
        const willOpen = configSectionElement.classList.contains('is-collapsed')
        // 再点一次当前展开的分区 = 全部收起（`0` 是「用户主动收起」的哨兵值）。
        openConfigSectionKey = willOpen ? sectionKey : 0
        syncConfigSectionOpenState()
      }
      sectionToggleElement.addEventListener('click', toggleSection)
      sectionToggleElement.addEventListener('keydown', (sectionToggleEvent: any) => {
        if (sectionToggleEvent.key !== 'Enter' && sectionToggleEvent.key !== ' ') return
        sectionToggleEvent.preventDefault()
        toggleSection()
      })
      configSectionElement.append(sectionToggleElement)
    }
    return (editorHost.panelElement.append(configSectionElement), configSectionElement)
  }
  /**
   * 把 `openConfigSectionKey` 落到 DOM：面板每次重绘后调用一次。
   *
   * **默认全部收起**：首帧（`undefined`）与「记住的序号在本轮渲染里不存在」（换了设备类别 /
   * 走了别的分支）都归零，面板先呈现成一份功能目录，点哪一段才展开哪一段。
   */
  function syncConfigSectionOpenState() {
    const sectionElements = Array.from(
      editorHost.panelElement.querySelectorAll('.i3d-collapsible-section'),
    ) as HTMLElement[]
    if (!sectionElements.length) return
    const sectionKeys = sectionElements.map((sectionElement: any) => Number(sectionElement.dataset.i3dConfigSectionKey))
    // 序号从 1 开始，`0` 永远不会命中，因此「全收起」状态会原样保留。
    if (openConfigSectionKey === undefined || !sectionKeys.includes(openConfigSectionKey)) openConfigSectionKey = 0
    for (const sectionElement of sectionElements) {
      const isOpen = Number((sectionElement as any).dataset.i3dConfigSectionKey) === openConfigSectionKey
      sectionElement.classList.toggle('is-collapsed', !isOpen)
      sectionElement
        .querySelector(':scope > .i3d-collapsible-section-toggle')
        ?.setAttribute('aria-expanded', isOpen ? 'true' : 'false')
    }
  }
  /**
   * 清空分区内容、保留折叠标题。
   *
   * 「出风 / 喷雾 / 吸风动画」这类分区会在运行时反复重绘内容；直接 `replaceChildren()` 会把
   * 标题连同折叠事件一起冲掉，之后标题点了没反应。重绘一律走这里。
   */
  function resetConfigSectionContent(configSectionElement: any) {
    const sectionToggleElement = configSectionElement.querySelector(':scope > .i3d-collapsible-section-toggle')
    configSectionElement.replaceChildren(...(sectionToggleElement ? [sectionToggleElement] : []))
    return configSectionElement
  }
  function createConfigRow(parentSectionElement: any) {
    const configRowElement = editorHost.createElement('div', 'i3d-config-row')
    return (parentSectionElement.append(configRowElement), configRowElement)
  }
  editorHost.saveButtonElement = saveButtonElement
  editorHost.saveStatusElement = saveStatusElement
  Object.assign(editorHost, {
    buildCurtainGroupOptions,
    ensureItemCollections,
    buildEditableFieldList,
    buildItemPayload,
    listChangedFields,
    closeAuxDialog,
    openMetricsDialog,
    openCurtainGroupBatchApplyDialog,
    syncPreviewSize,
    disposeEditor,
    buildRuntimeProperties,
    refreshEditorPreview,
    createSettingRow,
    createSelectRow,
    createNumberRow,
    createSizeRow,
    syncLinkedIconSize,
    listAddableModels,
    switchEditorKind,
    closeAddDialog,
    openAddDialog,
    openVacuumRoomPicker,
    renderVacuumShortcutPanel,
    createConfigSection,
    createConfigRow,
    resetConfigSectionContent,
    renderStatusRuleSection,
    openCurtainGroupDialog,
    renderCurtainGroupSection,
    openLightCombinationDialog,
    renderLightCombinationSection,
    renderExtraControlsSection,
    renderBoilerSection,
    renderAirPurifierBindingSection,
    openLabelBatchApplyDialog,
    renderPanel,
  })
  Object.defineProperty(editorHost, 'auxDialogElement', {
    get: () => auxDialogElement,
    set: (value: any) => {
      auxDialogElement = value
    },
    enumerable: true,
    configurable: true,
  })
}
