import { GENERIC_DEVICE_KINDS, genericDeviceProfile } from '../../devices/device/device'
import { MEDIA_DEVICE_PROFILES } from '@/studio/bridge/presets'

export function buildFloorCameraConfig(
  rawFloorConfig: any,
  applyPageAppearancePreset: (config: any) => any,
  transformFloorCamera: (pose: any, floorSelectionId?: any, isImmediate?: boolean) => any,
) {
  const pageAppearance = applyPageAppearancePreset(structuredClone(rawFloorConfig))
  if (
    ((pageAppearance.camera = transformFloorCamera(
      pageAppearance.floorCameras?.[pageAppearance.floorSelection] || pageAppearance.camera,
      pageAppearance.floorSelection,
    )),
    pageAppearance.lightCombinations &&
      (pageAppearance.lightCombinations = pageAppearance.lightCombinations.map((configCombinationEntry: any) => ({
        ...configCombinationEntry,
        ...(configCombinationEntry.focusCamera
          ? {
              focusCamera: transformFloorCamera(configCombinationEntry.focusCamera, pageAppearance.floorSelection),
            }
          : {}),
      }))),
    (pageAppearance.lights = (pageAppearance.lights || []).map((configLightEntry: any) => ({
      ...configLightEntry,
      ...(configLightEntry.focusCamera
        ? {
            focusCamera: transformFloorCamera(configLightEntry.focusCamera, pageAppearance.floorSelection),
          }
        : {}),
    }))),
    pageAppearance.security?.cameras &&
      (pageAppearance.security.cameras = (pageAppearance.security.cameras || []).map((configCameraEntry: any) => ({
        ...configCameraEntry,
        ...(configCameraEntry.focusCamera
          ? {
              focusCamera: transformFloorCamera(configCameraEntry.focusCamera, pageAppearance.floorSelection),
            }
          : {}),
      }))),
    pageAppearance.security?.presenceSensors &&
      (pageAppearance.security.presenceSensors = pageAppearance.security.presenceSensors.map(
        (configPresenceEntry: any) => ({
          ...configPresenceEntry,
          ...(configPresenceEntry.focusCamera
            ? {
                focusCamera: transformFloorCamera(configPresenceEntry.focusCamera, pageAppearance.floorSelection),
              }
            : {}),
        }),
      )),
    pageAppearance.environment)
  ) {
    for (const environmentGroupName of [
      'airConditioners',
      'heatingBoilers',
      'airers',
      'windowOpeners',
      'doorOpeners',
      'fans',
      'exhaustFans',
      'airPurifiers',
      'waterHeaters',
      'curtains',
      'curtainGroups',
      'temperatureHumidity',
    ])
      pageAppearance.environment[environmentGroupName] = (pageAppearance.environment[environmentGroupName] || []).map(
        (environmentGroupEntry: any) => ({
          ...environmentGroupEntry,
          ...(environmentGroupEntry.focusCamera
            ? {
                focusCamera: transformFloorCamera(environmentGroupEntry.focusCamera, pageAppearance.floorSelection),
              }
            : {}),
        }),
      )
  }
  for (const deviceGroupName of [
    'nas',
    'speakers',
    ...Object.values(MEDIA_DEVICE_PROFILES).map((profile) => profile.collection),
    'vacuums',
    ...GENERIC_DEVICE_KINDS.map((profileDeviceKindName) => genericDeviceProfile(profileDeviceKindName).collection),
  ])
    pageAppearance.devices?.[deviceGroupName] &&
      (pageAppearance.devices[deviceGroupName] = pageAppearance.devices[deviceGroupName].map(
        (configDeviceEntry: any) => ({
          ...configDeviceEntry,
          ...(configDeviceEntry.focusCamera
            ? {
                focusCamera: transformFloorCamera(configDeviceEntry.focusCamera, pageAppearance.floorSelection),
              }
            : {}),
        }),
      ))
  if (pageAppearance.devices?.vacuums) {
    for (const configVacuumEntry of pageAppearance.devices.vacuums)
      configVacuumEntry.followCamera &&
        (configVacuumEntry.followCamera = transformFloorCamera(
          configVacuumEntry.followCamera,
          pageAppearance.floorSelection,
        ))
  }
  return pageAppearance
}
