/**
 * 0.9.7 交互 3D / 日志诊断共享契约类型。
 *
 * 对应上游 `modules/interaction3d/extra-sources.js`、`light-combinations.js`、
 * `solar-binding.js` 与 `static/global-log.js` 新增字段；供配置编辑器、舞台、日志弹窗
 * 和后端校验共用，避免各模块重复声明后再漂移。
 */

/** 关联设备 / 独立实体来源的公共字段。 */
export interface InteractionDeviceBindingBase {
  entityId?: string
  deviceId?: string
  deviceName?: string
  cameraSource?: 'go2rtc' | string
  extraDevices?: Array<{ deviceId: string; deviceName?: string }>
  extraControls?: InteractionExtraControl[]
}

/** 附加功能 / 关联卡片记录（含独立 HA 实体）。 */
export interface InteractionExtraControl {
  entityId?: string
  type?: string
  label?: string
  sourceDeviceId?: string
  independent?: boolean
  /** 光伏面板绑定的发电实体（兼容旧字段）。 */
  solarLabel?: string
  [key: string]: unknown
}

/** 弹窗关联卡片布局：由前端拖拽/缩放写入并随场景持久化。 */
export interface PopupExtraLayout {
  /** 卡片在网格中的顺序。 */
  order?: number
  /** 卡片占用的列数 / 行数（上游 `popup-extras.js` 拖拽缩放字段）。 */
  colSpan?: number
  rowSpan?: number
  /** 归一化位置，百分比（0-100）。 */
  x?: number
  y?: number
  width?: number
  height?: number
  collapsed?: boolean
  [key: string]: unknown
}

/** 灯光同层组合（`config.lightCombinations`）。 */
export interface LightCombinationConfig {
  id: string
  label?: string
  floorId?: string
  memberIds: string[]
  x?: number
  y?: number
  height?: number
  size?: number
  iconSize?: number
  hitSize?: number
  icon?: string
  clickAction?: string
  [key: string]: unknown
}

/** 舞台中的组合灯光条目：组合展开后的虚拟条目。 */
export interface LightCombinationEntry<Item extends { id: string } = { id: string }> extends LightCombinationConfig {
  isLightCombination: true
  memberItems: Item[]
}

/** 光伏板设备配置（`config.solarPanels` / 3D Studio 属性面板）。 */
export interface SolarPanelConfig {
  id?: string
  type?: 'solar-panel'
  label?: string
  independent?: boolean
  entityId?: string
  deviceId?: string
  /** `#RRGGBB` 面板颜色。 */
  color?: string
  animationEnabled?: boolean
  animationEntityId?: string
  solarThreshold?: number
  statusRules?: Array<Record<string, unknown>>
  solarColumns?: number
  solarRows?: number
  solarTilt?: number
  solarBase?: number
  solarFinish?: 'blue' | 'black'
  [key: string]: unknown
}

/** 光伏候选实体（`solarOptions`）。 */
export interface SolarOption {
  entityId: string
  name: string
  unit?: string
  signal?: boolean
  production?: boolean
}

/** `GET /api/v1/logs` 响应。 */
export interface GlobalLogsResponse<TEntry = Record<string, unknown>> {
  items?: TEntry[]
  categories?: string[]
  dictionary?: {
    phases: Record<string, string>
    context: Record<string, string>
    types: Record<string, string>
    levels: Record<string, string>
    sources: string[]
  }
  retentionDays?: number
  total?: number
  hasMore?: boolean
  nextOffset?: number
  storage?: Record<string, unknown>
  related?: boolean
  /** 诊断版本；>=1 时列表支持 `abnormalOnly` 与 `abnormalIds`。 */
  diagnosisVersion?: number
  /** 当前筛选结果中的异常日志 id。 */
  abnormalIds?: string[]
}

/** 日志诊断摘要响应（`GET /api/v1/logs/diagnosis`）。 */
export interface LogDiagnosisResponse {
  eventId: string
  text: string
}

/** 日志查询筛选契约。 */
export interface GlobalLogQuery {
  level?: string
  category?: string
  type?: string
  source?: string
  time?: string
  search?: string
  pageSessionId?: string
  requestId?: string
  correlationId?: string
  /** 仅看异常日志（需服务端 `diagnosisVersion >= 1`）。 */
  abnormalOnly?: boolean
  limit?: number
  offset?: number
  format?: string
}

/** 备份/HA/资源请求失败的结构化诊断载荷（响应头 + detail 字段）。 */
export interface StructuredFailurePayload {
  code?: string
  reason?: string
  hint?: string
  stage?: string
  phase?: string
  retryAfterSeconds?: number
  persistenceState?: string
  upstreamStatus?: number
  exceptionType?: string
  causeReason?: string
  causeLocation?: string
  errno?: string
  validationRule?: string
  configurationPath?: string
  errors?: unknown
}
