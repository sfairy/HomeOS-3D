/** native extra panel 的纯分类/宽度规则（叶子模块，避免 panels 与 climate 互引）。 */
import { featureFlags } from '../devices/device/device-primitives'

/** 只读展示型域：没有可下发的服务，仅展示状态与属性。 */
const DISPLAY_DOMAINS = ['air_quality', 'device_tracker', 'event', 'geo_location']

const SERVICE_DOMAINS = [
  'ai_task',
  'assist_satellite',
  'conversation',
  'notify',
  'remote',
  'tts',
  'image_processing',
  'stt',
  'wake_word',
  'infrared',
  'radio_frequency',
]

const LIST_DOMAINS = ['calendar', 'todo', 'weather', 'update']

const COMPOUND_DOMAINS = ['humidifier', 'valve', 'lawn_mower', 'siren', 'alarm_control_panel', 'vacuum']

export const INPUT_DOMAINS = ['text', 'date', 'time', 'datetime']

function domainOf(entityIdOrDomain: any) {
  return String(entityIdOrDomain || '').split('.')[0]
}

/** 判断实体应该用哪种附加面板；返回域本身作为 kind，便于按域分派。 */
export function nativeExtraKind(entityIdOrDomain: any, state: any): string | null {
  const domain = domainOf(entityIdOrDomain)
  if (DISPLAY_DOMAINS.includes(domain)) return 'display'
  if (SERVICE_DOMAINS.includes(domain)) return 'service'
  if (LIST_DOMAINS.includes(domain)) return 'list'
  if (COMPOUND_DOMAINS.includes(domain)) return 'compound'
  if (INPUT_DOMAINS.includes(domain)) return domain
  if (domain === 'lock') return 'lock'
  if (domain === 'light') return 'light'
  if (domain === 'image') return 'image'
  if (domain === 'camera') return 'camera'
  if (domain === 'climate') return 'climate'
  if (domain === 'water_heater') return 'water_heater'
  if (domain === 'media_player') return 'media_player'
  if (domain === 'cover') return 'cover'
  if (domain === 'fan') {
    const attributes = (state?.newState || state)?.attributes || {}
    return featureFlags(attributes) & 0xe ? domain : null
  }
  return null
}

/** 各面板的可读最小宽度（px）。 */
export function nativeExtraMinimumWidth(entityIdOrDomain: any, state: any): number {
  const domain = domainOf(entityIdOrDomain)
  const attributes = (state?.newState || state)?.attributes || {}
  const flags = featureFlags(attributes)
  const inputWidth = { text: 144, date: 196, time: 160, datetime: 260 } as Record<string, number>
  if (inputWidth[domain]) return inputWidth[domain]
  if (domain === 'light')
    return (Array.isArray(attributes.supported_color_modes) ? attributes.supported_color_modes : []).some(
      (mode: string) => mode !== 'onoff',
    ) || flags & 0x2c
      ? 155
      : 124
  if (
    [
      'air_quality',
      'device_tracker',
      'event',
      'geo_location',
      'image_processing',
      'stt',
      'wake_word',
      'infrared',
      'radio_frequency',
    ].includes(domain)
  )
    return 124
  if (domain === 'lawn_mower') return 145
  if (domain === 'valve') return flags & 0x4 ? 155 : 145
  if (domain === 'humidifier') return 155
  if (domain === 'siren') return flags & 0x1c ? 155 : 124
  if (domain === 'alarm_control_panel') return attributes.code_format ? 210 : flags ? 155 : 145
  if (domain === 'lock') return 145
  if (domain === 'vacuum') return flags & 0x4100 ? 210 : 155
  if (domain === 'fan') return 155
  if (domain === 'cover') return flags & 0x84 ? 210 : 155
  if (domain === 'camera' || domain === 'image') return 96
  return 210
}
