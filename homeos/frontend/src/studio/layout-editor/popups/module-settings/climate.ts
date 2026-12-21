/** 组合弹窗中的「空调 / 浴霸」模块设置表单。 */
import { domElement } from '@/studio/shared/util/dom'

import { normalizedPopupClimateDeviceType } from '../../editor'
import { mutatePopupModule, type PopupMutatorContext } from '../popup-document'

const DEVICE_TYPE_OPTIONS: Array<[string, string]> = [
  ['auto', '自动识别'],
  ['air-conditioner', '空调'],
  ['bath-heater', '浴霸'],
]

export function createPopupClimateSettings(ctx: PopupMutatorContext, popupId: any, climateModule: any) {
  const climateContainerElement = domElement(document, 'div', 'popup-climate-settings')
  const deviceTypeRowElement = domElement(document, 'div', 'popup-cover-setting-row')
  const deviceTypeLabelElement = domElement(document, 'span', null, '设备类型')
  const deviceTypeOptionsElement = document.createElement('div')
  deviceTypeOptionsElement.className = 'popup-cover-setting-options'
  deviceTypeOptionsElement.setAttribute('role', 'group')
  deviceTypeOptionsElement.setAttribute('aria-label', '设备类型')
  const currentDeviceType = climateModule.properties?.deviceType || climateModule.deviceType
  const normalizedClimateType = normalizedPopupClimateDeviceType(currentDeviceType)
  for (const [deviceTypeOption, deviceTypeOptionLabel] of DEVICE_TYPE_OPTIONS) {
    const deviceTypeOptionButton = document.createElement('button')
    deviceTypeOptionButton.type = 'button'
    deviceTypeOptionButton.textContent = deviceTypeOptionLabel
    deviceTypeOptionButton.classList.toggle('active', deviceTypeOption === normalizedClimateType)
    deviceTypeOptionButton.setAttribute('aria-pressed', String(deviceTypeOption === normalizedClimateType))
    deviceTypeOptionButton.addEventListener('click', (deviceTypeClickEvent) => {
      deviceTypeClickEvent.stopPropagation()
      if (deviceTypeOption === normalizedClimateType) return
      mutatePopupModule(ctx, popupId, climateModule.id, 'climate', (updatedClimateModule) => {
        updatedClimateModule.properties = { ...(updatedClimateModule.properties || {}), deviceType: deviceTypeOption }
        // 旧的顶层 deviceType 与 properties.deviceType 是两套写法，写新值时一并清掉前者。
        delete updatedClimateModule.deviceType
      })
    })
    deviceTypeOptionsElement.append(deviceTypeOptionButton)
  }
  deviceTypeRowElement.append(deviceTypeLabelElement, deviceTypeOptionsElement)
  climateContainerElement.append(deviceTypeRowElement)
  return climateContainerElement
}
