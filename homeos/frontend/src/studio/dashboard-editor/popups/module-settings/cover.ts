/** 组合弹窗中的「窗帘」模块设置表单。 */
import { domElement } from '@/studio/shared/util/dom'

import { mutatePopupModule, type PopupMutatorContext } from '../popup-document'

interface CoverSettingRow {
  label: string
  property: string
  fallback: string
  allowed: string[]
  options: Array<[string, string]>
}

const COVER_SETTINGS: CoverSettingRow[] = [
  {
    label: '窗帘类型',
    property: 'coverKind',
    fallback: 'auto',
    allowed: ['auto', 'standard', 'dream', 'airer'],
    options: [
      ['auto', '自动识别'],
      ['standard', '普通窗帘'],
      ['dream', '梦幻帘'],
      ['airer', '晾衣机'],
    ],
  },
  {
    label: '开合方向',
    property: 'coverDirection',
    fallback: 'split',
    allowed: ['split', 'left', 'right'],
    options: [
      ['split', '双开'],
      ['left', '向左'],
      ['right', '向右'],
    ],
  },
  {
    label: '电机方向',
    property: 'coverMotorDirection',
    fallback: 'auto',
    allowed: ['auto', 'normal', 'reversed'],
    options: [
      ['auto', '跟随 HA'],
      ['normal', '正常'],
      ['reversed', '反向'],
    ],
  },
]

export function createPopupCoverSettings(ctx: PopupMutatorContext, popupId: any, coverModule: any) {
  const containerElement = domElement(document, 'div', 'popup-cover-settings')
  for (const settingRow of COVER_SETTINGS) {
    const rowElement = domElement(document, 'div', 'popup-cover-setting-row')
    const rowLabelElement = domElement(document, 'span', null, settingRow.label)
    const optionsGroupElement = document.createElement('div')
    optionsGroupElement.className = 'popup-cover-setting-options'
    optionsGroupElement.setAttribute('role', 'group')
    optionsGroupElement.setAttribute('aria-label', settingRow.label)
    const activeValue = coverModule.properties?.[settingRow.property]
    const fallback = settingRow.allowed.includes(activeValue) ? activeValue : settingRow.fallback
    for (const [optionValue, optionLabel] of settingRow.options) {
      const settingOptionButton = document.createElement('button')
      settingOptionButton.type = 'button'
      settingOptionButton.textContent = optionLabel
      settingOptionButton.classList.toggle('active', optionValue === fallback)
      settingOptionButton.setAttribute('aria-pressed', String(optionValue === fallback))
      settingOptionButton.addEventListener('click', (optionClickEvent) => {
        optionClickEvent.stopPropagation()
        if (optionValue === fallback) return
        mutatePopupModule(ctx, popupId, coverModule.id, 'cover', (updatedModule) => {
          updatedModule.properties = { ...(updatedModule.properties || {}), [settingRow.property]: optionValue }
        })
      })
      optionsGroupElement.append(settingOptionButton)
    }
    rowElement.append(rowLabelElement, optionsGroupElement)
    containerElement.append(rowElement)
  }
  return containerElement
}
