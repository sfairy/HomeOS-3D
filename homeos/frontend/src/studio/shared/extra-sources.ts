/**
 * 多设备 / 独立实体关联（上游 `extra-sources.js`）。
 *
 * 弹窗关联卡片的来源判定、主设备切换与清理都收在这里，配置编辑器、舞台弹窗和 3D 渲染
 * 共用同一套规则，避免各处对「主来源 / 独立实体 / go2rtc 无主设备」理解不一致。
 */

/** 一条关联设备记录。 */
export interface ExtraSourceDevice {
  deviceId: string
  deviceName?: string
  /** 主设备（条目绑定的那一台）。 */
  primary?: boolean
}

/** 一条附加功能 / 关联卡片记录。 */
export interface ExtraControlRecord {
  entityId?: string
  type?: string
  label?: string
  /** 该卡片来自哪台关联设备。 */
  sourceDeviceId?: string
  /** 独立 HA 实体：不从属于任何来源设备，必须由弹窗显式绑定身份。 */
  independent?: boolean
  /** 关联卡片的布局信息（上游 `popup-extras` 扩展字段）。 */
  layout?: Record<string, unknown>
  [key: string]: unknown
}

/** 带设备归属的实体目录条目。 */
export interface ExtraSourceEntityLike {
  entityId?: string
  deviceId?: string
  device_id?: string
  disabledBy?: unknown
  disabled_by?: unknown
  enabled?: boolean
  status?: string
  syncStatus?: string
}

export interface ExtraSourceBindingLike {
  entityId?: string
  deviceId?: string
  device_id?: string
  deviceName?: string
  cameraSource?: string
  extraDevices?: ExtraSourceDevice[]
  extraControls?: ExtraControlRecord[]
}

export type ExtraSourceLookup =
  | ReadonlyMap<string, { deviceId?: string; device_id?: string } | undefined>
  | ReadonlyArray<{ entityId?: string; deviceId?: string; device_id?: string }>

function lookupEntity(
  binding: ExtraSourceBindingLike,
  entities: ExtraSourceLookup = [],
): { deviceId?: string; device_id?: string } | undefined {
  if (entities instanceof Map) return entities.get(binding.entityId || '')
  return (entities as ReadonlyArray<{ entityId?: string; deviceId?: string; device_id?: string }>).find(
    (candidate) => candidate.entityId === binding.entityId,
  )
}

/** 设备项的主设备 id：`deviceId` 优先，其次从实体目录按主实体反查；go2rtc 视频源没有主设备。 */
export function primaryDeviceId(binding: ExtraSourceBindingLike, entities: ExtraSourceLookup = []): string {
  if (binding.cameraSource === 'go2rtc') return ''
  const entity = lookupEntity(binding, entities)
  return binding.deviceId || entity?.deviceId || entity?.device_id || ''
}

/** 合并后的设备清单：主设备排第一，其余按配置顺序去重（同 id 只留一条）。 */
export function extraSourceDevices(
  binding: ExtraSourceBindingLike,
  entities: ExtraSourceLookup = [],
): ExtraSourceDevice[] {
  const primary = primaryDeviceId(binding, entities)
  const seen = new Set<string>()
  return [
    ...(primary ? [{ deviceId: primary, deviceName: binding.deviceName || '当前设备', primary: true }] : []),
    ...(binding.extraDevices || []),
  ].filter((device) => device.deviceId && !seen.has(device.deviceId) && seen.add(device.deviceId))
}

/** 某个控件的归属设备：独立实体返回 `null`；否则显式 `sourceDeviceId` 优先，再算主设备。 */
export function extraSourceId(
  control: ExtraControlRecord,
  binding: ExtraSourceBindingLike,
  entities: ExtraSourceLookup = [],
): string | null {
  return control.independent ? null : control.sourceDeviceId || primaryDeviceId(binding, entities)
}

/** 该控件是否来自主设备（非独立实体、且没有显式来源设备）。 */
export function isPrimaryExtra(control: ExtraControlRecord): boolean {
  return !control.independent && !control.sourceDeviceId
}

/** 当前挂在主设备下的控件实体 id 集合。 */
export function primaryExtraIds(binding: ExtraSourceBindingLike): Set<string> {
  return new Set(
    (binding.extraControls || [])
      .filter(isPrimaryExtra)
      .map((control) => control.entityId)
      .filter((entityId): entityId is string => typeof entityId === 'string'),
  )
}

/**
 * 把「主设备下」的控件整体转交给某个附加设备（或清空交回主设备）。
 * 独立实体与其它来源设备的卡片保留不动，同时从关联设备列表中移除旧的来源设备。
 */
export function replacePrimaryExtras(
  binding: ExtraSourceBindingLike,
  sourceDeviceId = '',
): void {
  binding.extraControls = (binding.extraControls || [])
    .filter((control) => !isPrimaryExtra(control))
    .map((control) => {
      if (control.sourceDeviceId !== sourceDeviceId) return control
      const { sourceDeviceId: _removed, ...rest } = control
      return rest
    })
  if (binding.extraDevices)
    binding.extraDevices = binding.extraDevices.filter((device) => device.deviceId !== sourceDeviceId)
}

/** 移除一个附加设备：连同它名下的控件一起清掉（主设备与独立实体不受影响）。 */
export function removeExtraDevice(binding: ExtraSourceBindingLike, deviceId: string): void {
  binding.extraDevices = (binding.extraDevices || []).filter((device) => device.deviceId !== deviceId)
  binding.extraControls = (binding.extraControls || []).filter((control) => control.sourceDeviceId !== deviceId)
}

/** 该实体能否被选进「附加实体 / 独立实体」：必须是合法实体 id、未停用、未离线/丢失。 */
export function selectableExtraEntity(entity: ExtraSourceEntityLike | null | undefined): boolean {
  return (
    /^[a-z_]+\.[a-z0-9_]+$/.test(entity?.entityId || '') &&
    !entity?.disabledBy &&
    !entity?.disabled_by &&
    entity?.enabled !== false &&
    !['disabled', 'missing'].includes(entity?.status || entity?.syncStatus || '')
  )
}

/**
 * 切换弹窗主实体 / 主设备。
 *
 * 来源设备真的变化时才清理旧主设备的附加卡片；存在主来源卡片时先走 `confirm` 让用户确认，
 * 关联设备与独立实体卡片始终保留。
 */
export function changePopupPrimary(
  item: ExtraSourceBindingLike,
  candidate: ExtraSourceBindingLike,
  entities: ExtraSourceLookup = [],
  confirm: (proceed: () => void, message: string) => void,
  afterChange: () => void,
): void {
  const previousDevice = primaryDeviceId(item, entities)
  const nextDevice = primaryDeviceId(candidate, entities)
  const changed =
    previousDevice !== nextDevice || (!previousDevice && item.entityId !== candidate.entityId)
  const apply = () => {
    if (changed && (item.extraDevices?.length || item.extraControls?.length)) replacePrimaryExtras(item, nextDevice)
    if (item.extraControls && candidate.cameraSource !== 'go2rtc')
      item.extraControls = item.extraControls.filter((control) => control.entityId !== candidate.entityId)
    afterChange()
  }
  if (changed && item.extraControls?.some(isPrimaryExtra)) {
    confirm(apply, '更换来源将移除原主设备的附加卡片，关联设备和独立实体的卡片保留。')
  } else {
    apply()
  }
}
