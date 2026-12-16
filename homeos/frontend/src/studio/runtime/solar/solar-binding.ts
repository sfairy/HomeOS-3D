/**
 * 光伏板实体绑定辅助：从设备附加实体里筛选出发电状态/功率，并写入 `animationEntityId`。
 * 只有主附加源（非 `independent`、非 `sourceDeviceId` 关联设备）会驱动 3D 发电效果。
 */
export interface SolarCandidateEntity {
  entityId: string
  deviceId?: string
  name?: string
  attributes?: Record<string, any>
}

export interface SolarSourceOption {
  entityId: string
  name: string
  signal?: boolean
  unit?: string | null
  production?: boolean
}

import { isPrimaryExtra, selectableExtraEntity } from '@/studio/shared/extra-sources'
export { isPrimaryExtra }

export function solarOptions(device: Record<string, any>, entities: SolarCandidateEntity[] = []): SolarSourceOption[] {
  if (!device?.deviceId) return []
  const extraIds = new Set(
      (device.extraControls || []).filter((control: any) => !isPrimaryExtra(control)).map((control: any) => control.entityId),
    ),
    options: SolarSourceOption[] = []
  for (const entity of entities) {
    const { entityId, attributes = {} } = entity
    if (entity.deviceId !== device.deviceId || extraIds.has(entityId) || !selectableExtraEntity(entity)) continue
    const name = entity.name || attributes.friendly_name || entityId,
      haystack = [name, attributes.friendly_name, entityId.split('.')[1]]
        .join(' ')
        .toLowerCase()
        .replace(/[_-]/g, ' ')
    if (entityId.startsWith('binary_sensor.')) {
      if (/故障|报警|异常|未发电|停止发电|不发电|\b(?:error|fault|alarm|not|stopped)\b/.test(haystack)) continue
      options.push({
        entityId,
        name,
        signal: /正在发电|发电中|是否发电|发电状态|\b(?:generating|producing|production active)\b/.test(haystack),
      })
      continue
    }
    if (!entityId.startsWith('sensor.')) continue
    const unit = attributes.unit_of_measurement
    if (
      (unit && !['W', 'kW', 'MW'].includes(unit)) ||
      (!unit && attributes.device_class && attributes.device_class !== 'power') ||
      /峰值|最大|装机|上限|限值|额定|容量|预测|预估|昨日|平均|电量|用电|负载|上网|购电|组串|直流|储能|充电|放电|辐照|温度|频率|电流|电压|效率|减碳|时长|状态|\b(?:peak|max|rated|capacity|limit|forecast|average|energy|load|consumption|import|export|grid|battery|string|dc|mppt|pv\d+|voltage|temperature)\b/.test(
        haystack,
      )
    )
      continue
    const production = /发电功率|光伏功率|交流输出功率|\b(?:solar|pv|generation|production|ac output) (?:panel )?(?:power|watts)\b/.test(
      haystack,
    )
    if (
      unit ||
      production ||
      attributes.device_class === 'power' ||
      /功率|\b(?:power|watts)\b/.test(haystack)
    )
      options.push({ entityId, name, unit: unit || null, production })
  }
  return options
}

export function suggestedSolarSource(options: SolarSourceOption[]): string {
  const rank = options.filter((option) => option.signal || option.unit)
  for (const key of ['signal', 'production', 'unit'] as const) {
    const matches = rank.filter((option) => (option as any)[key])
    if (matches.length) return matches.length === 1 ? matches[0].entityId : ''
  }
  return ''
}

export function bindSolarSource(device: Record<string, any>, entityId: string | null | undefined) {
  if (!entityId) {
    delete device.animationEntityId
    return
  }
  const existing = device.extraControls?.find((control: any) => control.entityId === entityId)
  if (!device.deviceId || (existing && !isPrimaryExtra(existing))) return
  if (!existing) (device.extraControls ||= []).push({ entityId, type: 'state', label: '' })
  device.animationEntityId = entityId
  delete device.animationEnabled
  delete device.solarLabel
  delete device.solarThreshold
}
