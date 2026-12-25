/** 配置编辑器面板总装的公共上下文类型：`panel-assembly` 编排入口与各设备区块切片共用。 */

/** NAS 配置里的单个指标条目（`statusSource.metrics[]`）。 */
export interface NasMetricEntry {
  entityId: string
  label: string
  group: string
  columns?: number
  rows?: number
}

/** 选择器里读到的条目 / 模型字段（配置编辑器内部形状）。 */
export interface PickerChoiceRecord {
  id?: string
  label?: string
  icon?: string
  modelId?: string
  floorId?: string
  name?: string
}

/** 面板总装外部依赖（宿主 `attachEditorPanelRendering` 体内提升的兄弟函数 + 入参 `e`）。可变依赖 `refreshBatchButtons` 经 `refreshBatchButtonsCell` 注入以回写宿主 `let`。 */
export interface PanelAssemblyDeps {
  /** 配置编辑器上下文对象（`editorHost.panelElement` / `editorHost.createElement` / `editorHost.draftProperties` 等）。 */
  editorHost: any
  /** 批处理按钮重建器的可变单元（代理到宿主 `let refreshBatchButtons`）。 */
  refreshBatchButtonsCell: { current: () => any }
  /** 局部重绘编辑器预览。 */
  refreshEditorPreview: (markChanged?: boolean) => any
  /** 建一个分区容器（标题 + section）；`collapsible: false` 表示常驻展开（配置范围等）。 */
  createConfigSection: (sectionTitle: any, sectionOptions?: { collapsible?: boolean; hideTitle?: boolean }) => any
  /** 下拉行。参数较多（容器 / 标签 / 选项 / 回调），按不透明回调注入。 */
  createSelectRow: (...args: any[]) => any
  /** 行控件工厂（标签 + 控件 → 一行元素）。 */
  createSettingRow: (rowContainer: any, rowLabel: any, rowControl: any) => any
  /** 关闭「新增」确认弹窗。 */
  closeAddDialog: () => any
  /** 建一个配置行容器。 */
  createConfigRow: (parentSectionElement: any) => any
  /** 数字输入行。参数较多，按不透明回调注入。 */
  createNumberRow: (...args: any[]) => any
  /** 按设备种类切换编辑会话（决定字段集与基线快照）。参数较多，按不透明回调注入。 */
  switchEditorKind: (...args: any[]) => any
  /** 尺寸行（宽 / 高 / 点击范围 / 缓动时长）。 */
  createSizeRow: (sizeRowContainer: any, sizeRowLabel: any, readSizeValue: any, onSizeValueChange: any) => any
  /** 「一键应用到其他」批量对话框（灯光 / 幕布分组共用）。 */
  openCurtainGroupBatchApplyDialog: (sourceGroup: any, linkedFieldProbe?: boolean) => any
  /** 列出改动过的字段名（用于「N 项修改」计数）。 */
  listChangedFields: (changedItem: any) => any
  /** 吸尘器快捷面板。 */
  renderVacuumShortcutPanel: () => any
  /** 额外控制项分区（空调 / 晾衣架 / 风扇 / 净化器 / 热水器的附加控件）。 */
  renderExtraControlsSection: () => any
  /** 运行时属性（供状态规则与持久化共用的形状）。参数较多，按不透明回调注入。 */
  buildRuntimeProperties: (...args: any[]) => any
  /** 可新增的模型清单。 */
  listAddableModels: () => any[]
  /** 打开「新增」弹窗。 */
  openAddDialog: (addDialogTriggerEvent?: any) => any
  /** 幕布分组分区。 */
  renderCurtainGroupSection: (curtainGroup: any) => any
  /** 灯光组合分区。 */
  renderLightCombinationSection: (combination: any) => any
  renderBoilerSection: () => any
  openMetricsDialog: (metricsTargetEntry: any) => any
  /** 空气净化器绑定分区。 */
  renderAirPurifierBindingSection: (sizeFieldContainer: any, sizeFieldTarget: any, sizeFieldOptions: any) => any
  /** 打开幕布分组对话框。 */
  openCurtainGroupDialog: (onCancel: any) => any
  /** 打开灯光组合对话框。 */
  openLightCombinationDialog: (target: any, addToExisting?: boolean) => any
  /** 图标尺寸联动。 */
  syncLinkedIconSize: (targetConfig: any, nextButtonSize: any) => any
  /** 状态规则分区渲染（已先搬入 `./panel-sections`，此处按宿主薄绑定注入）。 */
  renderStatusRuleSection: (statusSettingsSectionElement: any, statusItem: any, statusOptions?: any) => any
  /** 保存按钮元素（宿主 `const`，第 615 行建）。 */
  saveButtonElement: any
}

/** 递归自调用 `renderPanel()` 的句柄（复用同一 deps）。 */
export type PanelRenderPanel = () => unknown
