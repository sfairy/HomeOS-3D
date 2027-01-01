import { GENERIC_DEVICE_KINDS, genericDeviceProfile } from '../devices/device/device'
import { MEDIA_DEVICE_KINDS, isMediaDeviceKind, mediaDeviceProfile } from '@/studio/bridge/presets'
import { SPEAKER_MODEL_TYPES } from '../devices/speaker/speaker'
import { courtyardGateModelId, isCourtyardGate } from '@/studio/shared/courtyard-gates'

export function pageDimming(config: any, activeModule: any, isFocusMode = false) {
  const moduleKey =
    (
      {
        'water-heater': 'devices',
        airer: 'devices',
        fan: 'environment',
        purifier: 'environment',
        climate: 'environment',
        cover: 'environment',
        'temperature-humidity': 'environment',
        nas: 'devices',
        speaker: 'devices',
        ...Object.fromEntries(MEDIA_DEVICE_KINDS.map((mediaKind) => [mediaKind, 'devices'])),
        'vacuum-shortcut': 'vacuum',
        ...Object.fromEntries(GENERIC_DEVICE_KINDS.map((genericDeviceKind) => [genericDeviceKind, 'devices'])),
      } as any
    )[activeModule] || activeModule
  if (!['overview', 'light', 'environment', 'devices', 'vacuum', 'security'].includes(moduleKey))
    return {
      page: moduleKey,
      strength: 0,
      enabled: false,
    }
  const clampPercent = (candidateValue: any, fallbackValue: any) =>
      Number.isFinite(candidateValue) ? Math.max(0, Math.min(100, candidateValue)) : fallbackValue,
    dimStrengthPercent = clampPercent(
      config.pageDimStrength?.[moduleKey],
      moduleKey === 'overview' ? 0 : clampPercent(config.environment?.dimStrength, 70),
    ),
    saturationPercent = clampPercent(config.pageSaturation?.[moduleKey], moduleKey === 'overview' ? 100 : 75)
  return {
    page: moduleKey,
    saturation: saturationPercent,
    enabled: moduleKey !== 'overview' || dimStrengthPercent > 0 || saturationPercent < 100,
    strength: Math.min(
      100,
      dimStrengthPercent + (isFocusMode && moduleKey !== 'overview' ? clampPercent(config.focusDimStrength, 15) : 0),
    ),
  }
}
const MODEL_TYPE_TO_PAGE = {
    entry: 'security',
    door: 'security',
    storagewaterheater: 'devices',
    gaswaterheater: 'devices',
    airer: 'devices',
    fan: 'environment',
    'ceiling-fan': 'environment',
    airpurifier: 'environment',
    wallac: 'environment',
    floorac: 'environment',
    airoutlet: 'environment',
    curtain: 'environment',
    nas: 'devices',
    ...Object.fromEntries(SPEAKER_MODEL_TYPES.map((speakerModelType) => [speakerModelType, 'devices'])),
    ...Object.fromEntries(MEDIA_DEVICE_KINDS.map((mediaKind) => [mediaDeviceProfile(mediaKind)!.modelType, 'devices'])),
    robotvacuum: 'vacuum',
    camera: 'security',
    presence: 'security',
    ...Object.fromEntries(
      GENERIC_DEVICE_KINDS.flatMap((profileDeviceKind) =>
        (genericDeviceProfile(profileDeviceKind).modelTypes || [genericDeviceProfile(profileDeviceKind).modelType]).map(
          (profileModelType: any) => [profileModelType, 'devices'],
        ),
      ),
    ),
  },
  MODEL_TYPE_TO_DEVICE_KIND = {
    entry: 'lock',
    door: 'lock',
    storagewaterheater: 'climate',
    gaswaterheater: 'climate',
    airer: 'cover',
    fan: 'climate',
    'ceiling-fan': 'climate',
    airpurifier: 'climate',
    wallac: 'climate',
    floorac: 'climate',
    airoutlet: 'climate',
    curtain: 'cover',
    nas: 'nas',
    ...Object.fromEntries(SPEAKER_MODEL_TYPES.map((speakerModelType) => [speakerModelType, 'speaker'])),
    ...Object.fromEntries(MEDIA_DEVICE_KINDS.map((mediaKind) => [mediaDeviceProfile(mediaKind)!.modelType, mediaKind])),
    robotvacuum: 'vacuum',
    camera: 'camera',
    presence: 'presence',
    ...Object.fromEntries(
      GENERIC_DEVICE_KINDS.flatMap((mappedDeviceKind) =>
        (genericDeviceProfile(mappedDeviceKind).modelTypes || [genericDeviceProfile(mappedDeviceKind).modelType]).map(
          (mappedModelType: any) => [mappedModelType, mappedDeviceKind],
        ),
      ),
    ),
  }
function isModelTypeBound(modelType: any, bindingCandidate: any) {
  if (!bindingCandidate) return false
  const deviceKind = (MODEL_TYPE_TO_DEVICE_KIND as any)[modelType]
  return GENERIC_DEVICE_KINDS.includes(deviceKind)
    ? !!bindingCandidate.deviceId
    : deviceKind === 'lock'
      ? [
          'doorEntityId',
          'batteryEntityId',
          'battery2EntityId',
          'entityId',
          'doorEventEntityId',
          'doorOpenEntityId',
          'doorCloseEntityId',
        ].some((entityFieldName) => bindingCandidate[entityFieldName])
      : deviceKind === 'nas'
        ? !!(bindingCandidate.entityId || bindingCandidate.statusSource?.deviceId)
        : isMediaDeviceKind(deviceKind)
          ? !!(bindingCandidate.entityId || bindingCandidate.powerEntityId)
          : (['fan', 'ceiling-fan', 'airpurifier', 'storagewaterheater', 'gaswaterheater'].includes(modelType) ||
                (['wallac', 'floorac', 'airoutlet'].includes(modelType) &&
                  bindingCandidate.climateType === 'bath-heater')) &&
              bindingCandidate.deviceId
            ? true
            : !!bindingCandidate.entityId
}
export function pageModelBindings(floors: any, sceneBindings: any, page: any, floorId: any) {
  const map = new Map<string, any>(
    sceneBindings.map((sceneBinding: any) => [
      JSON.stringify([sceneBinding.floorId, sceneBinding.modelId]),
      sceneBinding,
    ]),
  )
  return floors
    .filter((floor: any) => floorId === 'all' || floor.id === floorId)
    .flatMap((floorOfScene: any) =>
      [
        ...(floorOfScene.scene?.items || []).map((sceneItem: any) =>
          sceneItem?.id && isCourtyardGate(sceneItem)
            ? { ...sceneItem, id: courtyardGateModelId(sceneItem.id), type: 'door' }
            : sceneItem,
        ),
        ...(floorOfScene.scene?.doors || []).map((doorItem: any) => ({
          ...doorItem,
          id: 'door:' + doorItem.id,
          type: 'door',
        })),
      ].flatMap((sceneItem) => {
        const itemPage = (MODEL_TYPE_TO_PAGE as any)[sceneItem.type]
        if (!itemPage || (page !== 'overview' && itemPage !== page)) return []
        const stringify = JSON.stringify([floorOfScene.id, sceneItem.id]),
          existingBinding = map.get(stringify)
        return isModelTypeBound(sceneItem.type, existingBinding)
          ? [
              {
                ...existingBinding,
                id: existingBinding?.id || 'presentation:' + stringify,
                floorId: floorOfScene.id,
                modelId: sceneItem.id,
                deviceKind: (MODEL_TYPE_TO_DEVICE_KIND as any)[sceneItem.type],
                modelType: sceneItem.type,
                modelAvailable: true,
                visible: true,
                previewOnly: !existingBinding,
              },
            ]
          : []
      }),
    )
}
