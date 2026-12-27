/** 控制命令绑定校验（上游 `modules/interaction3d/control-bindings.js`）。覆盖独立附加卡片（必须带齐 `bindingId` / `bindingFloorId` / `bindingModelId`）、通用设备附加集合、媒体设备附加、门锁与环境设备。 */

import { mediaDeviceProfile } from '@/studio/bridge/presets'
import { GENERIC_DEVICE_KINDS, genericDeviceProfile } from '../devices/device/device'

const GENERIC_DEVICE_COLLECTIONS = GENERIC_DEVICE_KINDS.map(
  (deviceKind) => genericDeviceProfile(deviceKind)?.collection,
).filter((collection): collection is string => typeof collection === 'string' && collection.length > 0)

const ENVIRONMENT_EXTRA_COLLECTIONS: Record<string, string> = {
  'climate-extra': 'airConditioners',
  'heating-boiler-extra': 'heatingBoilers',
  'airer-extra': 'airers',
  'fan-extra': 'fans',
  'exhaust-fan-extra': 'exhaustFans',
  'purifier-extra': 'airPurifiers',
  'water-heater-extra': 'waterHeaters',
}

const ENVIRONMENT_KIND_COLLECTIONS: Record<string, string> = {
  'door-opener': 'doorOpeners',
  'heating-boiler': 'heatingBoilers',
  'bath-heater': 'airConditioners',
  'window-opener': 'windowOpeners',
  airer: 'airers',
  fan: 'fans',
  'exhaust-fan': 'exhaustFans',
}

const DOMAIN_COLLECTIONS: Record<string, string> = {
  cover: 'curtains',
  climate: 'airConditioners',
  fan: 'airPurifiers',
  water_heater: 'waterHeaters',
}

export function hasControlBinding(properties: any, command: any): boolean {
  if (!properties || typeof command?.entityId !== 'string') return false
  const { deviceKind, domain, service, entityId, bindingId, bindingFloorId, bindingModelId } = command
  if (!service || !entityId.startsWith(`${domain}.`)) return false
  const { devices, environment, security } = properties,
    matchesBinding = (list: any, predicate: (item: any) => boolean) =>
      Array.isArray(list) &&
      list.some(
        (item: any) =>
          item &&
          (!bindingId || item.id === bindingId) &&
          (!bindingFloorId || item.floorId === bindingFloorId) &&
          (!bindingModelId || item.modelId === bindingModelId) &&
          predicate(item),
      ),
    matchesEntity = (item: any) => item?.entityId === entityId,
    matchesExtra = (item: any) =>
      Array.isArray(item.extraControls) &&
      item.extraControls.some(
        (control: any) =>
          matchesEntity(control) && (!control.independent || Boolean(bindingId && bindingFloorId && bindingModelId)),
      ),
    isMomentary = service === 'turn_on' || service === 'turn_off'
  if (deviceKind === 'game-console')
    return domain === 'media_player' && matchesBinding(devices?.playstations, (item) => item.mainEntityId === entityId)
  if (deviceKind === 'speaker') return domain === 'media_player' && matchesBinding(devices?.speakers, matchesEntity)
  if (deviceKind === 'computer')
    return (
      isMomentary &&
      (domain === 'switch' || domain === 'input_boolean') &&
      matchesBinding(devices?.computers, (item) => item.powerEntityId === entityId)
    )
  if (deviceKind === 'camera-extra') return matchesBinding(security?.cameras, matchesExtra)
  if (deviceKind === 'vacuum-extra') return matchesBinding(devices?.vacuums, matchesExtra)
  if (deviceKind === 'speaker-extra') return matchesBinding(devices?.speakers, matchesExtra)
  const mediaExtraProfile =
    typeof deviceKind === 'string' && deviceKind.endsWith('-extra') ? mediaDeviceProfile(deviceKind.slice(0, -6)) : null
  if (mediaExtraProfile) return matchesBinding(devices?.[mediaExtraProfile.collection], matchesExtra)
  if (deviceKind === 'device-extra')
    return GENERIC_DEVICE_COLLECTIONS.some((collection) =>
      matchesBinding(
        devices?.[collection],
        (item: any) =>
          matchesExtra(item) ||
          (isMomentary &&
            (domain === 'switch' || domain === 'input_boolean' || domain === 'fan') &&
            (item?.entityId === entityId || item?.mainEntityId === entityId)),
      ),
    )
  if (Object.hasOwn(ENVIRONMENT_EXTRA_COLLECTIONS, deviceKind))
    return matchesBinding(environment?.[ENVIRONMENT_EXTRA_COLLECTIONS[deviceKind]], matchesExtra)
  const mediaProfile =
    mediaDeviceProfile(deviceKind) || (domain === 'media_player' ? mediaDeviceProfile('television') : null)
  if (mediaProfile)
    return (
      (domain === 'media_player' || (domain === 'switch' && isMomentary)) &&
      matchesBinding(
        devices?.[mediaProfile.collection],
        (item: any) => ((isMomentary && item.powerEntityId) || item.entityId) === entityId,
      )
    )
  if (deviceKind === 'lock' || domain === 'lock')
    return domain === 'lock' && matchesBinding(security?.locks, matchesEntity)
  const collection = ENVIRONMENT_KIND_COLLECTIONS[deviceKind] || DOMAIN_COLLECTIONS[domain]
  return collection
    ? matchesBinding(
        environment?.[collection],
        (item: any) => matchesEntity(item) && (deviceKind !== 'bath-heater' || item.climateType === 'bath-heater'),
      )
    : false
}
